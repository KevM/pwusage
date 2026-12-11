import PWUsageCore
import SwiftUI

/// What "How this is worked out" shows for the open job, captured when it opens.
extension LoadTimingView {
    /// Builds the sheet's content on demand, so the page doesn't price breakdowns on every pass. A blocked estimate has
    /// no numbers, so its sheet holds only where the data comes from.
    func detailsSnapshotBuilder(_ pass: SmartShiftPass) -> () -> SmartShiftDetailsSnapshot {
        let kind = SmartShiftDetailsKind.resolve(plan: pass.priced.plan, hasVerdict: pass.verdict != nil)
        return {
            // The estimate runs here when a server plan answered the page without it: the sheet's notes,
            // forecast credit and diagnostics describe it.
            let onDevice = pass.onDevice()
            let verdict = SmartShiftPass.verdict(onDevice.screen)
            switch kind {
            case let .plan(plan):
                return detailsSnapshot(pass, onDevice: onDevice, content: planContent(plan))
            case .estimate:
                return detailsSnapshot(pass, onDevice: onDevice, content: verdict.map {
                    estimateContent(pass, evaluation: onDevice.evaluation, verdict: $0)
                } ?? .dataOnly)
            case .dataOnly:
                return detailsSnapshot(pass, onDevice: onDevice, content: .dataOnly)
            }
        }
    }

    private func detailsSnapshot(
        _ pass: SmartShiftPass, onDevice: (evaluation: SmartShiftEvaluation, screen: SmartShiftScreen),
        content: SmartShiftDetailsSnapshot.Content
    ) -> SmartShiftDetailsSnapshot {
        let evaluation = onDevice.evaluation
        let notes = SmartShiftPass.verdict(onDevice.screen)?.notes ?? []
        let diagnostics = SmartShiftDiagnostics(
            siteId: site.id, app: .current, job: pass.job, now: pass.now,
            balanceSourceTime: pass.balanceSourceTime, billingCycleEnd: pass.billingCycleEnd,
            currencyCode: currencyCode, timeZone: timeZone, timing: pass.timing, evaluation: evaluation,
            intervals: pass.intervals, context: pass.context,
            forecastFetchedAt: coordinator.publishedForecastFetchedAt)
        return SmartShiftDetailsSnapshot(
            jobID: pass.job.id,
            content: content,
            footer: detailsFooter(forecastNotes: notes, usesSolar: evaluation.projection == .forecast),
            capturedAt: pass.now,
            diagnostics: diagnostics,
            initialChoice: pickedChoice.flatMap { $0.jobID == pass.job.id ? $0.choice : nil })
    }

    private func planContent(_ plan: EvVehicleChargePlan) -> SmartShiftDetailsSnapshot.Content {
        let forecast = coordinator.evCalendarForecast
        return .plan(EvPlanDetails(
            plan: plan, timeZoneID: forecast?.timeZone ?? timeZone,
            currencyCode: forecast?.currencyCode ?? currencyCode))
    }

    private func estimateContent(_ pass: SmartShiftPass, evaluation: SmartShiftEvaluation,
                                 verdict: SmartShiftVerdict) -> SmartShiftDetailsSnapshot.Content {
        let comparison = evaluation.result.comparison
        let usedForecast = evaluation.forecast == .ready
        var breakdowns: [CostBreakdown] = []
        var ruledOutNote: String?
        if let comparison {
            breakdowns = SmartShiftPresentation.costBreakdowns(.init(
                comparison: comparison, profile: pass.job, timing: pass.timing, now: pass.now,
                billingCycleEnd: pass.billingCycleEnd, currencyCode: currencyCode, timeZone: timeZone))
            ruledOutNote = SmartShiftPresentation.ruledOutNote(
                comparison: comparison, profile: pass.job, timing: pass.timing, now: pass.now, timeZone: timeZone)
        }
        let picked = pickedChoice.flatMap { $0.jobID == pass.job.id ? $0.choice : nil }
        return .estimate(verdict, SmartShiftEstimateDetails(
            comparison: comparison,
            rows: SmartShiftPresentation.periodRows(timing: pass.timing, currencyCode: currencyCode),
            breakdowns: SmartShiftPresentation.breakdowns(breakdowns, leading: picked ?? .recommended),
            ruledOutNote: ruledOutNote,
            forecastFetchedAt: usedForecast ? coordinator.publishedForecastFetchedAt : nil,
            contextAsOf: usedForecast ? coordinator.loadPlanningContext?.asOf : nil))
    }

    /// Where the sheet's numbers come from: the bill's dates and freshness, the last calendar sync, the
    /// forecast notes and the forecast's credit when it contributed.
    func detailsFooter(forecastNotes: [SmartShiftVerdict.Note], usesSolar: Bool) -> SmartShiftDetailsFooter {
        var footer = SmartShiftDetailsFooter(
            lastCalendarSync: SmartShiftDetailsFooter.calendarSyncLine(
                coordinator.evCalendarForecast?.lastSyncedAt, timeZoneID: timeZone),
            forecastNotes: forecastNotes,
            attribution: coordinator.attributionDescriptor(usesSolar: usesSolar).map {
                .init(text: $0.attribution, url: $0.attributionURL)
            })
        if let response {
            let cycleStart = DashboardPresentation.date(
                response.currentBill.cycleStart, timeZoneIdentifier: timeZone, dateStyle: .short)
            let cycleEnd = DashboardPresentation.date(
                response.currentBill.cycleEnd, timeZoneIdentifier: timeZone, dateStyle: .short)
            footer.billingCycle = "Billing cycle \(cycleStart) – \(cycleEnd)"
            footer.energyThrough = LoadTimingPresentation.sourceTimeSummary(
                response.sources.energyDataThrough, timeZone: timeZone)
            let calculatedAt = DashboardPresentation.date(
                response.sources.calculatedAt, timeZoneIdentifier: timeZone, dateStyle: .medium, timeStyle: .short)
            footer.calculated = "Calculated \(calculatedAt)"
            footer.freshness = .init(
                isUnavailable: coordinator.bill.isUnavailable, energyDataThrough: response.sources.energyDataThrough)
        }
        return footer
    }
}
