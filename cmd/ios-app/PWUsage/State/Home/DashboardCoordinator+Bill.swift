import Foundation
import PWUsageCore

extension DashboardCoordinator {
    func performBill(siteID: String, generation: Int) async {
        defer {
            if generation == siteGeneration { billTask = nil }
        }
        do {
            let response: MobileBillResponse
            if let conditionalAPI = api as? any MobileConditionalDashboardDataAPI {
                response = try await conditionalAPI.fetchBill(siteID: siteID, reusing: bill.response)
            } else {
                response = try await api.fetchBill(siteID: siteID)
            }
            guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled else { return }
            publishBillResponse(response)
            if accountScopeID != nil, api is any MobileTariffDataAPI {
                _ = try? await revalidateTariffTimeline()
            }
            guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled else { return }
            await syncSavingsFlows(for: response, generation: generation)
        } catch {
            guard !isAbandonedRequest() else { return }
            guard generation == siteGeneration else { return }
            recordAttempt(.bill)
            handle(error, generation: generation, endpoint: .bill)
        }
    }

    private func publishBillResponse(_ response: MobileBillResponse) {
        recordAttempt(.bill)
        bill.response = response
        billSuccessGeneration += 1
        let successTime = now()
        bill.lastSuccess = successTime
        bill.isRestored = false
        cache?.storeBill(response, at: successTime)
        bill.isUnavailable = false
        bill.freshReadingWait = nil
    }
}
