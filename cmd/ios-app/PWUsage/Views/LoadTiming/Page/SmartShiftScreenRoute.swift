import Foundation

/// Which page the Smart Shift screen shows before any job's answer is known. The loading page is only for what is
/// still coming: with no bill and none on its way (the bill is unavailable) the screen says so instead.
enum SmartShiftScreenRoute: Equatable {
    case jobsUnavailable, loading, noJobs, page, noResponse

    static func resolve(jobsUnavailable: Bool, jobsLoading: Bool, hasJob: Bool, hasPass: Bool,
                        billUnavailable: Bool) -> SmartShiftScreenRoute {
        if jobsUnavailable { return .jobsUnavailable }
        if jobsLoading { return .loading }
        if !hasJob { return .noJobs }
        if hasPass { return .page }
        return billUnavailable ? .noResponse : .loading
    }
}
