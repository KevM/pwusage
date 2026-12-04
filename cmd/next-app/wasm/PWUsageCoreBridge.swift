import FoundationEssentials

private struct SiteTimeZonePayload: Decodable {
    let identifier: String
    let initialOffsetSeconds: Int
    let transitions: [SiteTimeZone.Transition]

    var siteTimeZone: SiteTimeZone {
        SiteTimeZone(
            identifier: identifier,
            initialOffsetSeconds: initialOffsetSeconds,
            transitions: transitions
        )
    }
}

private struct BridgeError: Error {
    let code: String
    let message: String
}

private struct BridgeErrorPayload: Encodable {
    let error: String
    let code: String
}

private func bridgeErrorPayload(for error: Error) -> BridgeErrorPayload {
    if let bridgeError = error as? BridgeError {
        return BridgeErrorPayload(error: bridgeError.message, code: bridgeError.code)
    }
    if let decodingError = error as? DecodingError {
        return BridgeErrorPayload(error: "Invalid request JSON: \(decodingError)", code: "invalid_request")
    }
    if let forecastError = error as? SolarForecastError {
        let code = switch forecastError {
        case .duplicateInterval: "duplicate_interval"
        case .incompleteCoverage: "incomplete_coverage"
        case .nonFiniteValue: "non_finite_value"
        }
        return BridgeErrorPayload(error: "Solar forecast error: \(forecastError)", code: code)
    }
    if let openMeteoError = error as? OpenMeteoClientError {
        return BridgeErrorPayload(error: "Open-Meteo error: \(openMeteoError)", code: "invalid_weather_response")
    }
    if let arrayError = error as? OpenMeteoArrayModel.Error {
        return BridgeErrorPayload(error: "Array model error: \(arrayError)", code: "invalid_input")
    }
    return BridgeErrorPayload(error: String(describing: error), code: "bridge_error")
}

private func makeDecoder() -> JSONDecoder {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .secondsSince1970
    decoder.nonConformingFloatDecodingStrategy = .convertFromString(
        positiveInfinity: "Infinity",
        negativeInfinity: "-Infinity",
        nan: "NaN"
    )
    return decoder
}

private func makeEncoder() -> JSONEncoder {
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .secondsSince1970
    encoder.nonConformingFloatEncodingStrategy = .convertToString(
        positiveInfinity: "Infinity",
        negativeInfinity: "-Infinity",
        nan: "NaN"
    )
    return encoder
}

private func encodeResponse<T: Encodable>(
    _ value: T,
    outPtr: UnsafeMutablePointer<Int32>,
    outBytes: UnsafeMutablePointer<Int32>
) throws -> Int32 {
    let data = try makeEncoder().encode(value)
    let pointer = pwAllocate(Int32(max(data.count, 1)))
    if !data.isEmpty {
        data.copyBytes(to: pointer.assumingMemoryBound(to: UInt8.self), count: data.count)
    }
    outPtr.pointee = Int32(Int(bitPattern: pointer))
    outBytes.pointee = Int32(data.count)
    return 0
}

private func runJsonBridge<Request: Decodable, Response: Encodable>(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>,
    body: (Request) throws -> Response
) -> Int32 {
    outPtr.pointee = 0
    outBytes.pointee = 0
    do {
        let data = byteCount > 0 ? Data(bytes: input, count: Int(byteCount)) : Data("{}".utf8)
        let request = try makeDecoder().decode(Request.self, from: data)
        let response = try body(request)
        return try encodeResponse(response, outPtr: outPtr, outBytes: outBytes)
    } catch {
        let payload = bridgeErrorPayload(for: error)
        _ = try? encodeResponse(payload, outPtr: outPtr, outBytes: outBytes)
        return 1
    }
}

@_cdecl("pw_allocate")
func pwAllocate(_ byteCount: Int32) -> UnsafeMutableRawPointer {
    .allocate(byteCount: max(Int(byteCount), 1), alignment: MemoryLayout<Double>.alignment)
}

@_cdecl("pw_free")
func pwFree(_ pointer: UnsafeMutableRawPointer) {
    pointer.deallocate()
}

// MARK: - BillPricing & BillOutlook

private struct BillInputBucket: Decodable {
    let planName: String
    let periodName: String
    let gridWh: Double
    let buyRate: Double
    let sellRate: Double

    var pricingBucket: BillUsageBucket {
        BillUsageBucket(
            planName: planName, periodName: periodName, buyRate: buyRate, sellRate: sellRate,
            gridWh: gridWh, loadWh: 0, solarWh: 0
        )
    }
}

@_cdecl("bill_price")
func billPrice(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ output: UnsafeMutablePointer<Double>,
    _ outputCount: Int32
) -> Int32 {
    do {
        let data = Data(bytes: input, count: Int(byteCount))
        let buckets = try makeDecoder().decode([BillInputBucket].self, from: data)
        guard buckets.count == Int(outputCount) else { return 1 }
        let costs = BillPricing.costs(buckets.map(\.pricingBucket))
        for (index, cost) in costs.enumerated() {
            output.advanced(by: index).initialize(to: cost)
        }
        return 0
    } catch {
        return 1
    }
}

private struct BillOutlookEvaluateRequest: Decodable {
    let history: BillOutlookHistory
    let context: LoadTimingForecastEstimator.PlanningContext
    let forecast: [SolarForecastInterval]?
    let now: Date
    let cycleEnd: Date
    let siteTimeZone: SiteTimeZonePayload
}

private struct BillOutlookEvaluateResponse: Encodable {
    let points: [BillOutlookPoint]
    let usesSolar: Bool
    let usesHistory: Bool
    let bestShift: BillOutlookShift?
}

@_cdecl("bill_outlook_evaluate")
func billOutlookEvaluate(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: BillOutlookEvaluateRequest) in
        guard req.now.timeIntervalSince1970.isFinite,
              req.cycleEnd.timeIntervalSince1970.isFinite,
              req.context.asOf.timeIntervalSince1970.isFinite else {
            throw BridgeError(code: "invalid_input", message: "Non-finite timestamp in bill outlook request")
        }
        let result = BillOutlook.evaluate(BillOutlook.Inputs(
            history: req.history,
            context: req.context,
            forecast: req.forecast ?? [],
            now: req.now,
            cycleEnd: req.cycleEnd,
            siteTimeZone: req.siteTimeZone.siteTimeZone
        ))
        let bestShift: BillOutlookShift? = if let end = result.points.last, end.date == req.cycleEnd {
            BillOutlook.bestShift(projected: end, remaining: req.history.tariffTimeline)
        } else {
            nil
        }
        return BillOutlookEvaluateResponse(
            points: result.points,
            usesSolar: result.usesSolar,
            usesHistory: result.usesHistory,
            bestShift: bestShift
        )
    }
}

// MARK: - SolarLayout & SiteHistoryCheckpoints

private func validateSolarSamples(
    timestamps: [Double],
    solarWh: [Double],
    latitude: Double,
    longitude: Double
) throws -> [(timestamp: Date, solarWh: Double)] {
    guard timestamps.count == solarWh.count else {
        throw BridgeError(code: "invalid_input", message: "timestamps and solarWh must have equal length")
    }
    guard latitude.isFinite, (-90 ... 90).contains(latitude),
          longitude.isFinite, (-180 ... 180).contains(longitude) else {
        throw BridgeError(code: "invalid_input", message: "Invalid latitude or longitude")
    }
    guard timestamps.allSatisfy(\.isFinite), solarWh.allSatisfy(\.isFinite) else {
        throw BridgeError(code: "non_finite_value", message: "timestamps and solarWh must contain finite numbers")
    }
    return zip(timestamps, solarWh).map {
        (timestamp: Date(timeIntervalSince1970: $0), solarWh: $1)
    }
}

private struct SolarLayoutDetectRequest: Decodable {
    let timestamps: [Double]
    let solarWh: [Double]
    let latitude: Double
    let longitude: Double
    let siteTimeZone: SiteTimeZonePayload
    let detectedAt: Date?
}

private struct SolarLayoutDetectResponse: Encodable {
    let result: DetectedSolarLayout
    let forecastLayout: SolarLayout?
    let historyOutlook: SolarLayoutHistoryOutlook
}

@_cdecl("solar_layout_detect")
func solarLayoutDetect(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SolarLayoutDetectRequest) in
        let samples = try validateSolarSamples(
            timestamps: req.timestamps, solarWh: req.solarWh,
            latitude: req.latitude, longitude: req.longitude
        )
        let result = try SolarLayoutDetector.detect(
            samples: samples,
            latitude: req.latitude,
            longitude: req.longitude,
            siteTimeZone: req.siteTimeZone.siteTimeZone,
            checkCancellation: {}
        )
        let detectedAt = req.detectedAt ?? Date(timeIntervalSince1970: req.timestamps.last ?? 0)
        return SolarLayoutDetectResponse(
            result: result,
            forecastLayout: SolarLayoutDetector.forecastLayout(result, detectedAt: detectedAt),
            historyOutlook: SolarLayoutDetector.historyOutlook(result)
        )
    }
}

private struct SolarLayoutDaysRequest: Decodable {
    let timestamps: [Double]
    let solarWh: [Double]
    let latitude: Double
    let longitude: Double
    let siteTimeZone: SiteTimeZonePayload
}

private struct SolarLayoutClassifyDaysResponse: Encodable {
    let days: [String: SolarDayType]
    let clearDays: Int
    let producingDays: Int
}

@_cdecl("solar_layout_classify_days")
func solarLayoutClassifyDays(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SolarLayoutDaysRequest) in
        let samples = try validateSolarSamples(
            timestamps: req.timestamps, solarWh: req.solarWh,
            latitude: req.latitude, longitude: req.longitude
        )
        let classification = try SolarLayoutDetector.classifyDays(
            samples: samples,
            latitude: req.latitude,
            longitude: req.longitude,
            siteTimeZone: req.siteTimeZone.siteTimeZone,
            checkCancellation: {}
        )
        return SolarLayoutClassifyDaysResponse(
            days: classification.days,
            clearDays: classification.clearDays,
            producingDays: classification.producingDays
        )
    }
}

private struct SiteHistoryCheckpointEvalRequest: Decodable {
    let checkedDays: Int
    let sortedCheckedDays: Int?
    let lastAssessedCheckedDays: Int
    let detectedTargets: [SiteHistoryCheckpoints.Target]?
    let clearDays: Int
    let producingDays: Int
    let hasLocation: Bool
    let layoutConfidence: SolarLayoutConfidence?
    let lastDetectionResult: DetectedSolarLayout?
    let atBound: Bool
    let recentDays: Int
    let initialCheckpointDays: Int
}

private struct SiteHistoryCheckpointEvalResponse: Encodable {
    let sortDue: Bool
    let detectionDue: Bool
    let reachedTargets: [SiteHistoryCheckpoints.Target]
    let finishReason: SiteHistoryFinishReason?
}

@_cdecl("site_history_checkpoint_eval")
func siteHistoryCheckpointEval(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SiteHistoryCheckpointEvalRequest) in
        guard req.checkedDays >= 0, req.clearDays >= 0, req.producingDays >= req.clearDays,
              req.lastAssessedCheckedDays >= 0, req.recentDays >= 0, req.initialCheckpointDays >= 0 else {
            throw BridgeError(code: "invalid_input", message: "Invalid checkpoint counts")
        }
        var days: [String: SolarDayType] = [:]
        for index in 0 ..< req.clearDays { days["c\(index)"] = .clear }
        for index in 0 ..< (req.producingDays - req.clearDays) { days["o\(index)"] = .cloudy }
        let classification = SolarDayClassification(days: days)
        let reachedTargets = SiteHistoryCheckpoints.Target.reached(
            producingDays: req.producingDays,
            clearDays: req.clearDays
        ).sorted { $0.rawValue < $1.rawValue }

        if req.layoutConfidence == .high {
            let finished = req.checkedDays >= req.recentDays || req.atBound
            let sortDue = finished && req.sortedCheckedDays != req.checkedDays
            let finishReason: SiteHistoryFinishReason? = finished
                ? (req.lastAssessedCheckedDays == 0 ? .layoutAlreadyUsable : .layoutFound)
                : nil
            return SiteHistoryCheckpointEvalResponse(
                sortDue: sortDue,
                detectionDue: false,
                reachedTargets: reachedTargets,
                finishReason: finishReason
            )
        }
        guard req.hasLocation else {
            let finishReason: SiteHistoryFinishReason? =
                (!req.atBound && req.checkedDays >= req.initialCheckpointDays) ? .locationNeeded : nil
            return SiteHistoryCheckpointEvalResponse(
                sortDue: false,
                detectionDue: false,
                reachedTargets: reachedTargets,
                finishReason: finishReason
            )
        }
        let sortDue = req.atBound
            ? true
            : SiteHistoryCheckpoints.sortDue(checked: req.checkedDays, sortedCheckedDays: req.sortedCheckedDays)
        let detectionDue = req.atBound
            ? (req.producingDays >= SolarLayoutDetector.minHistoryDays
                && req.checkedDays > req.lastAssessedCheckedDays)
            : SiteHistoryCheckpoints.detectionDue(
                classification,
                checked: req.checkedDays,
                lastAssessedCheckedDays: req.lastAssessedCheckedDays,
                detectedTargets: req.detectedTargets
            )
        let detectorFinish = req.lastDetectionResult.flatMap {
            SiteHistoryCheckpoints.finishReason($0, atBound: req.atBound)
        }
        let finishReason = detectorFinish
            ?? ((!req.atBound && req.checkedDays >= req.initialCheckpointDays && req.producingDays == 0)
                ? .noSolarProduction : nil)
        return SiteHistoryCheckpointEvalResponse(
            sortDue: sortDue,
            detectionDue: detectionDue,
            reachedTargets: reachedTargets,
            finishReason: finishReason
        )
    }
}

// MARK: - SolarForecast

private struct OpenMeteoForecastRequest: Decodable {
    let weather: OpenMeteoWeather
    let layout: SolarLayout
    let location: SolarHomeLocation
    let windowStart: Date
    let windowEnd: Date
    let siteTimeZone: SiteTimeZonePayload
    let retainingAdjacentDays: Bool?
}

private struct OpenMeteoForecastResponse: Encodable {
    let intervals: [SolarForecastInterval]
}

@_cdecl("solar_forecast_open_meteo")
func solarForecastOpenMeteo(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: OpenMeteoForecastRequest) in
        guard req.windowEnd > req.windowStart else {
            throw BridgeError(code: "invalid_window", message: "windowEnd must be greater than windowStart")
        }
        let window = DateInterval(start: req.windowStart, end: req.windowEnd)
        let intervals = try req.weather.intervals(
            layout: req.layout,
            location: req.location,
            window: window,
            siteTimeZone: req.siteTimeZone.siteTimeZone,
            retainingAdjacentDays: req.retainingAdjacentDays ?? false
        )
        return OpenMeteoForecastResponse(intervals: intervals)
    }
}

private struct PastForecastHourPayload: Decodable {
    let hourStart: Date
    let energyWh: Double
}

private struct SolarForecastCorrectRequest: Decodable {
    let intervals: [SolarForecastInterval]
    let fetchedAt: Date
    let now: Date
    let siteTimeZone: SiteTimeZonePayload
    let acClipKw: Double?
    let sameDayPastForecast: [PastForecastHourPayload]
    let dayAheadPastForecast: [PastForecastHourPayload]
    let actuals: [MobileSolarActualsHour]
}

private struct ForecastCorrectionDTO: Encodable {
    let hourFactors: [String: Double]
    let fallbackFactor: Double
    let samples: Int

    init(_ correction: SolarForecastCorrection) {
        hourFactors = Dictionary(uniqueKeysWithValues: correction.hourFactors.map { (String($0.key), $0.value) })
        fallbackFactor = correction.fallbackFactor
        samples = correction.samples
    }
}

private struct SolarForecastCorrectResponse: Encodable {
    let sameDay: ForecastCorrectionDTO
    let dayAhead: ForecastCorrectionDTO
    let intervals: [SolarForecastInterval]
}

@_cdecl("solar_forecast_correct")
func solarForecastCorrect(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SolarForecastCorrectRequest) in
        guard req.fetchedAt.timeIntervalSince1970.isFinite,
              req.now.timeIntervalSince1970.isFinite else {
            throw BridgeError(code: "invalid_input", message: "Non-finite fetchedAt or now timestamp")
        }
        if let acClipKw = req.acClipKw {
            guard acClipKw.isFinite, acClipKw > 0 else {
                throw BridgeError(code: "invalid_input", message: "acClipKw must be finite and greater than 0")
            }
        }
        for interval in req.intervals {
            guard interval.periodStart.timeIntervalSince1970.isFinite,
                  interval.periodEnd.timeIntervalSince1970.isFinite,
                  interval.periodStart < interval.periodEnd,
                  interval.powerKw.isFinite, interval.powerKw >= 0,
                  interval.cautiousPowerKw.map({ $0.isFinite && $0 >= 0 }) ?? true else {
                throw BridgeError(
                    code: "invalid_input",
                    message: "Forecast intervals must have periodStart < periodEnd and finite non-negative power"
                )
            }
        }
        for entry in req.sameDayPastForecast + req.dayAheadPastForecast {
            guard entry.hourStart.timeIntervalSince1970.isFinite, entry.energyWh.isFinite else {
                throw BridgeError(code: "invalid_input", message: "Past forecast entries must be finite")
            }
        }
        let zone = req.siteTimeZone.siteTimeZone
        let sameDayMap = Dictionary(
            req.sameDayPastForecast.map { ($0.hourStart, $0.energyWh) },
            uniquingKeysWith: { _, latest in latest }
        )
        let dayAheadMap = Dictionary(
            req.dayAheadPastForecast.map { ($0.hourStart, $0.energyWh) },
            uniquingKeysWith: { _, latest in latest }
        )
        let sameDay = SolarForecastCorrection.derive(
            pastForecastWh: sameDayMap, actuals: req.actuals, siteTimeZone: zone, now: req.now
        )
        let dayAhead = SolarForecastCorrection.derive(
            pastForecastWh: dayAheadMap, actuals: req.actuals, siteTimeZone: zone, now: req.now
        )
        let cohort = SolarForecastCohortCorrection(sameDay: sameDay, dayAhead: dayAhead)
        let corrected = cohort.apply(
            to: req.intervals, fetchedAt: req.fetchedAt, siteTimeZone: zone, acClipKw: req.acClipKw
        )
        return SolarForecastCorrectResponse(
            sameDay: ForecastCorrectionDTO(sameDay),
            dayAhead: ForecastCorrectionDTO(dayAhead),
            intervals: corrected
        )
    }
}

// MARK: - Smart Shift (LoadTiming)

private struct SmartShiftEvaluateRequest: Decodable {
    let now: Date
    let timing: LoadTiming
    let forecastAvailable: Bool
    let intervals: [SolarForecastInterval]?
    let context: LoadTimingForecastEstimator.PlanningContext?
    let balanceSourceTime: Date?
    let billingCycleEnd: Date
    let currencyCode: String
    let siteTimeZone: SiteTimeZonePayload
    let profiles: [LoadProfile]
}

private struct SmartShiftSafetyDTO: Encodable {
    let kind: String
    let periodKey: String?

    init(_ safety: LoadTimingForecastEstimator.Safety) {
        switch safety {
        case .nowSafe:
            kind = "nowSafe"
            periodKey = nil
        case .nowUnsafe(let key):
            kind = "nowUnsafe"
            periodKey = key
        case .noSafeStart(let key):
            kind = "noSafeStart"
            periodKey = key
        }
    }
}

private struct SmartShiftComparisonDTO: Encodable {
    let costNow: Double
    let recommendedStart: Date
    let recommendedEnd: Date
    let recommendedCost: Double
    let savings: Double
    let bestAlternativeSavings: Double
    let estimatedSolarContribution: Double
    let horizonStart: Date
    let horizonEnd: Date
    let evaluatedStarts: [Date]
    let assumptions: [String]
    let hasUnobservedBalance: Bool
    let lanes: [LoadTimingForecastEstimator.BalanceLane]
    let periodSwitches: [Date]
    let projectionEnd: Date
    let projectionEndsAtRateChange: Bool
    let safetyEnd: Date
    let safety: SmartShiftSafetyDTO
    let ruledOut: LoadTimingForecastEstimator.RuledOut?
    let usesHistory: Bool

    init(_ comparison: LoadTimingForecastEstimator.Comparison) {
        costNow = comparison.costNow
        recommendedStart = comparison.recommendedStart
        recommendedEnd = comparison.recommendedEnd
        recommendedCost = comparison.recommendedCost
        savings = comparison.savings
        bestAlternativeSavings = comparison.bestAlternativeSavings
        estimatedSolarContribution = comparison.estimatedSolarContribution
        horizonStart = comparison.horizonStart
        horizonEnd = comparison.horizonEnd
        evaluatedStarts = comparison.evaluatedStarts
        assumptions = comparison.assumptions
        hasUnobservedBalance = comparison.hasUnobservedBalance
        lanes = comparison.lanes
        periodSwitches = comparison.periodSwitches
        projectionEnd = comparison.projectionEnd
        projectionEndsAtRateChange = comparison.projectionEndsAtRateChange
        safetyEnd = comparison.safetyEnd
        safety = SmartShiftSafetyDTO(comparison.safety)
        ruledOut = comparison.ruledOut
        usesHistory = comparison.usesHistory
    }
}

private struct SmartShiftEvaluationItem: Encodable {
    let profileId: String
    let projection: LoadTimingForecastEstimator.Projection.Kind?
    let forecastUnavailableReason: LoadTimingForecastEstimator.UnavailableReason?
    let comparison: SmartShiftComparisonDTO?
    let unavailableReason: LoadTimingForecastEstimator.UnavailableReason?
}

private struct SmartShiftEvaluateResponse: Encodable {
    let evaluations: [SmartShiftEvaluationItem]
    let minorUnit: Double
}

@_cdecl("smart_shift_evaluate")
func smartShiftEvaluate(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SmartShiftEvaluateRequest) in
        let zone = req.siteTimeZone.siteTimeZone
        let inputs = SmartShiftEvaluationInputs(
            now: req.now,
            timing: req.timing,
            forecast: req.forecastAvailable ? .ready : .none,
            intervals: req.intervals,
            context: req.context,
            balanceSourceTime: req.balanceSourceTime,
            billingCycleEnd: req.billingCycleEnd,
            currencyCode: req.currencyCode,
            timeZone: zone.identifier,
            siteTimeZone: zone
        )
        var capturedForecastReason: LoadTimingForecastEstimator.UnavailableReason?
        let evaluate = SmartShiftEvaluator.evaluator(inputs) { reason in
            capturedForecastReason = reason
            return reason.rawValue
        }
        let items = req.profiles.map { profile -> SmartShiftEvaluationItem in
            capturedForecastReason = nil
            let evaluation = evaluate(profile)
            let forecastReason: LoadTimingForecastEstimator.UnavailableReason? =
                if case .unusable = evaluation.forecast { capturedForecastReason } else { nil }
            return SmartShiftEvaluationItem(
                profileId: profile.id,
                projection: evaluation.projection,
                forecastUnavailableReason: forecastReason,
                comparison: evaluation.result.comparison.map(SmartShiftComparisonDTO.init),
                unavailableReason: evaluation.result.unavailableReason
            )
        }
        return SmartShiftEvaluateResponse(
            evaluations: items,
            minorUnit: LoadTimingForecastEstimator.currencyMinorUnit(req.currencyCode)
        )
    }
}

private struct SmartShiftCarEstimateRequest: Decodable {
    let capacityKwh: Double
    let initialStateOfCharge: Double
    let targetStateOfCharge: Double
    let chargingLevel: CarChargingLevel
    let snapStatesOfCharge: Bool?
}

private struct SmartShiftCarEstimateResponse: Encodable {
    let batteryKwh: Double
    let wallKwh: Double
    let durationHours: Double
    let initialStateOfCharge: Double
    let targetStateOfCharge: Double
}

@_cdecl("smart_shift_car_estimate")
func smartShiftCarEstimate(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SmartShiftCarEstimateRequest) in
        var settings = CarLoadSettings(
            capacityKwh: req.capacityKwh,
            initialStateOfCharge: req.initialStateOfCharge,
            targetStateOfCharge: req.targetStateOfCharge,
            chargingLevel: req.chargingLevel
        )
        if req.snapStatesOfCharge == true {
            settings = CarChargeSteps.settings(settings, settingCurrent: req.initialStateOfCharge)
            settings = CarChargeSteps.settings(settings, settingTarget: req.targetStateOfCharge)
        }
        guard let estimate = LoadTimingEstimator.carChargeEstimate(settings: settings) else {
            throw BridgeError(code: "invalid_car_settings", message: "Invalid car charge settings")
        }
        return SmartShiftCarEstimateResponse(
            batteryKwh: estimate.batteryKwh,
            wallKwh: estimate.wallKwh,
            durationHours: estimate.durationHours,
            initialStateOfCharge: settings.initialStateOfCharge,
            targetStateOfCharge: settings.targetStateOfCharge
        )
    }
}

// MARK: - Savings

private struct SavingsEvaluateRequest: Decodable {
    let days: [EnergyFlowDay]
    let timeline: SiteTariffsTimelineResponse
    let billingDay: Int
    let now: Date
    let measuredAgingPercentPerYear: Double?
}

private struct SavingsEvaluateResponse: Encodable {
    let cycle: SavingsFigures
    let cycleStart: Date
    let cycleEnd: Date
    let year: SavingsFigures
    let lifetime: SavingsFigures
    let firstStoredDay: Date?
    let batteryStartDay: String?
    let payback: PaybackResult?
}

private func savingsResolvers(_ timeline: SiteTariffsTimelineResponse) throws -> (RatePeriodResolver, RatePeriodResolver) {
    guard !timeline.periods.isEmpty, let actual = RatePeriodResolver(timeline: timeline) else {
        throw BridgeError(code: "no_rate_plan", message: "Savings requires a site rate plan")
    }
    guard let reference = RatePeriodResolver(referenceOf: timeline) else {
        throw BridgeError(code: "no_fixed_comparison_plan", message: "Savings requires a fixed comparison plan")
    }
    return (actual, reference)
}

/// The report, payback and response from priced cycles; shared by the all-days and the cached paths.
private func savingsResponse(
    cycleResults: [SavingsCycleResult],
    firstStoredDay: Date?,
    batteryStartDay: String?,
    timeline: SiteTariffsTimelineResponse,
    resolvers: (actual: RatePeriodResolver, reference: RatePeriodResolver),
    billingDay: Int,
    now: Date,
    measuredAgingPercentPerYear: Double?
) -> SavingsEvaluateResponse {
    let costs = timeline.systemCosts
    let starts = ComponentStarts.make(
        solarDay: costs.map { $0.solar?.installDate ?? $0.siteInstalled },
        powerwallDay: costs?.powerwall?.installDate ?? batteryStartDay,
        timeZone: resolvers.actual.siteTimeZone
    )
    let report = SavingsCalculator.report(
        cycleResults: cycleResults, rates: SavingsRates(actual: resolvers.actual, reference: resolvers.reference, now: now),
        billingDay: billingDay, firstStoredDay: firstStoredDay, batteryStartDay: batteryStartDay, starts: starts
    )
    let payback = costs.flatMap {
        PaybackCalculator.compute(
            report: report, costs: $0, measuredAgingPercentPerYear: measuredAgingPercentPerYear,
            timeZone: resolvers.actual.siteTimeZone, now: now
        )
    }
    let cycle = BillingCycle.current(billingDay: billingDay, now: now, timeZone: resolvers.actual.siteTimeZone)
    return SavingsEvaluateResponse(
        cycle: report.cycle, cycleStart: cycle.start, cycleEnd: cycle.end,
        year: report.year, lifetime: report.lifetime,
        firstStoredDay: report.firstStoredDay, batteryStartDay: report.batteryStartDay, payback: payback
    )
}

@_cdecl("savings_evaluate")
func savingsEvaluate(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SavingsEvaluateRequest) in
        let resolvers = try savingsResolvers(req.timeline)
        guard !req.days.isEmpty else {
            throw BridgeError(code: "no_history", message: "Savings requires energy flow history")
        }
        let costs = req.timeline.systemCosts
        let scenarios = SavingsScenarioFlows.build(
            days: req.days, battery: req.timeline.battery, batteryStartOverride: costs?.powerwall?.installDate
        )
        let starts = ComponentStarts.make(
            solarDay: costs.map { $0.solar?.installDate ?? $0.siteInstalled },
            powerwallDay: costs?.powerwall?.installDate ?? scenarios.batteryStartDay,
            timeZone: resolvers.0.siteTimeZone
        )
        let report = SavingsCalculator.compute(
            scenarios: scenarios, actual: resolvers.0, reference: resolvers.1, billingDay: req.billingDay,
            now: req.now, starts: starts
        )
        let payback = costs.flatMap {
            PaybackCalculator.compute(
                report: report, costs: $0, measuredAgingPercentPerYear: req.measuredAgingPercentPerYear,
                timeZone: resolvers.0.siteTimeZone, now: req.now
            )
        }
        let cycle = BillingCycle.current(billingDay: req.billingDay, now: req.now, timeZone: resolvers.0.siteTimeZone)
        return SavingsEvaluateResponse(
            cycle: report.cycle, cycleStart: cycle.start, cycleEnd: cycle.end,
            year: report.year, lifetime: report.lifetime,
            firstStoredDay: report.firstStoredDay, batteryStartDay: report.batteryStartDay, payback: payback
        )
    }
}

private struct SavingsCyclesRequest: Decodable {
    let timeline: SiteTariffsTimelineResponse
    let billingDay: Int
    let now: Date
    let firstDayStart: Date
}

private struct SavingsCyclesResponse: Encodable {
    let cycles: [SavingsCycle]
}

/// The billing cycles a Savings evaluation prices, oldest first: the units the server caches.
@_cdecl("savings_cycles")
func savingsCycles(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SavingsCyclesRequest) in
        let resolvers = try savingsResolvers(req.timeline)
        return SavingsCyclesResponse(cycles: SavingsCalculator.cycles(
            billingDay: req.billingDay, firstDayStart: req.firstDayStart, now: req.now,
            timeZone: resolvers.0.siteTimeZone
        ))
    }
}

private struct SavingsPriceRunRequest: Decodable {
    let days: [EnergyFlowDay]
    let cycles: [SavingsCycle]
    let carry: SavingsBatteryCarry
    let timeline: SiteTariffsTimelineResponse
    let now: Date
}

private struct SavingsPriceRunResponse: Encodable {
    let cycles: [SavingsPricedCycle]
}

/// Prices consecutive cycles from their days and the battery carry before them.
@_cdecl("savings_price_run")
func savingsPriceRun(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SavingsPriceRunRequest) in
        let resolvers = try savingsResolvers(req.timeline)
        return SavingsPriceRunResponse(cycles: SavingsCalculator.priceRun(
            days: req.days, cycles: req.cycles, carry: req.carry,
            battery: SavingsBattery(
                battery: req.timeline.battery, startOverride: req.timeline.systemCosts?.powerwall?.installDate
            ),
            rates: SavingsRates(actual: resolvers.0, reference: resolvers.1, now: req.now)
        ))
    }
}

private struct SavingsFinishRequest: Decodable {
    let cycles: [SavingsCycleResult]
    let firstStoredDay: Date
    let batteryStartDay: String?
    let timeline: SiteTariffsTimelineResponse
    let billingDay: Int
    let now: Date
    let measuredAgingPercentPerYear: Double?
}

/// The `savings_evaluate` response from every cycle's result.
@_cdecl("savings_finish")
func savingsFinish(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SavingsFinishRequest) in
        let resolvers = try savingsResolvers(req.timeline)
        return savingsResponse(
            cycleResults: req.cycles, firstStoredDay: req.firstStoredDay, batteryStartDay: req.batteryStartDay,
            timeline: req.timeline, resolvers: resolvers, billingDay: req.billingDay, now: req.now,
            measuredAgingPercentPerYear: req.measuredAgingPercentPerYear
        )
    }
}

// MARK: - Solar Health

private struct SolarHealthEvaluateRequest: Decodable {
    let timestamps: [Double]
    let solarWh: [Double]
    let latitude: Double
    let longitude: Double
    let timeZone: String
    let manual: ManualSolarLayout?
    let detected: DetectedSolarLayout?
    let weather: SolarHealthWeather?
    let now: Date
}

private struct SolarHealthEvaluateResponse: Encodable {
    let source: SolarHealthReference.Source
    struct Score: Encodable {
        let scoreVsNew: Double
        let comparedMonths: Int
        let ratedEfficiency: Double
        let bandPercent: Double
        let isProvisional: Bool
        let perDirection: [SolarHealthCapacity.Direction]

        init(_ score: SolarHealthReport.HealthScore) {
            scoreVsNew = score.scoreVsNew
            comparedMonths = score.comparedMonths
            ratedEfficiency = score.ratedEfficiency
            bandPercent = score.bandPercent
            isProvisional = score.isProvisional
            perDirection = score.perDirection
        }
    }

    let score: Score?
    let findings: [SolarHealthFinding]
    let trend: SolarHealthReport.ChangeOverTime
    let potentialVsActual: SolarHealthReport.PotentialVsActual?
    let report: SolarHealthReport
    let inspection: SolarHealthInspection

    init(report: SolarHealthReport, inspection: SolarHealthInspection) {
        source = report.source
        score = report.healthScore.map(Score.init)
        findings = report.allFindings
        trend = report.changeOverTime
        potentialVsActual = report.potentialVsActual
        self.report = report
        self.inspection = inspection
    }
}

@_cdecl("solar_health_evaluate")
func solarHealthEvaluate(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SolarHealthEvaluateRequest) in
        let samples = try validateSolarSamples(
            timestamps: req.timestamps, solarWh: req.solarWh, latitude: req.latitude, longitude: req.longitude
        )
        guard !samples.isEmpty else {
            throw BridgeError(code: "no_history", message: "Solar Health requires solar history")
        }
        guard let timeZone = TimeZone(identifier: req.timeZone),
              let reference = SolarHealthReference(manual: req.manual, detected: req.detected) else {
            throw BridgeError(code: "no_solar_reference", message: "Solar Health requires site time zone and solar layout")
        }
        let weather = req.weather ?? SolarHealthWeather()
        let result = try SolarHealthPass.compute(
            samples: samples,
            place: .init(reference: reference, latitude: req.latitude, longitude: req.longitude, timeZone: timeZone),
            context: .init(now: req.now, snowDays: weather.snowDays),
            checkCancellation: {}
        )
        let health = SolarHealthClassifier.classify(result, manual: req.manual, now: req.now, rainDays: weather.rainDays)
        return SolarHealthEvaluateResponse(
            report: health, inspection: SolarHealthInspection(result, weather: weather)
        )
    }
}

private struct SolarHealthEvaluateYearRequest: Decodable {
    let year: Int
    let timestamps: [Double]
    let solarWh: [Double]
    let latitude: Double
    let longitude: Double
    let timeZone: String
    let manual: ManualSolarLayout?
    let detected: DetectedSolarLayout?
    let weather: SolarHealthWeather?
}

@_cdecl("solar_health_evaluate_year")
func solarHealthEvaluateYear(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SolarHealthEvaluateYearRequest) in
        let samples = try validateSolarSamples(
            timestamps: req.timestamps, solarWh: req.solarWh, latitude: req.latitude, longitude: req.longitude
        )
        guard !samples.isEmpty else {
            throw BridgeError(code: "no_history", message: "Solar Health requires solar history")
        }
        guard let timeZone = TimeZone(identifier: req.timeZone),
              let reference = SolarHealthReference(manual: req.manual, detected: req.detected) else {
            throw BridgeError(code: "no_solar_reference", message: "Solar Health requires site time zone and solar layout")
        }
        let weather = req.weather ?? SolarHealthWeather()
        return try SolarHealthPass.computeYear(
            year: req.year,
            samples: samples,
            place: .init(reference: reference, latitude: req.latitude, longitude: req.longitude, timeZone: timeZone),
            snowDays: Set(weather.snowDays),
            checkCancellation: {}
        )
    }
}

private struct SolarHealthFinishRequest: Decodable {
    let years: [SolarHealthPass.YearOutput]
    let latitude: Double
    let longitude: Double
    let timeZone: String
    let manual: ManualSolarLayout?
    let detected: DetectedSolarLayout?
    let weather: SolarHealthWeather?
    let now: Date
}

@_cdecl("solar_health_finish")
func solarHealthFinish(
    _ input: UnsafeRawPointer,
    _ byteCount: Int32,
    _ outPtr: UnsafeMutablePointer<Int32>,
    _ outBytes: UnsafeMutablePointer<Int32>
) -> Int32 {
    runJsonBridge(input, byteCount, outPtr, outBytes) { (req: SolarHealthFinishRequest) in
        guard !req.years.isEmpty else {
            throw BridgeError(code: "no_history", message: "Solar Health requires solar history")
        }
        guard let timeZone = TimeZone(identifier: req.timeZone),
              let reference = SolarHealthReference(manual: req.manual, detected: req.detected) else {
            throw BridgeError(code: "no_solar_reference", message: "Solar Health requires site time zone and solar layout")
        }
        let weather = req.weather ?? SolarHealthWeather()
        let result = try SolarHealthPass.finishYears(
            req.years,
            place: .init(reference: reference, latitude: req.latitude, longitude: req.longitude, timeZone: timeZone),
            checkCancellation: {}
        )
        let health = SolarHealthClassifier.classify(result, manual: req.manual, now: req.now, rainDays: weather.rainDays)
        return SolarHealthEvaluateResponse(
            report: health, inspection: SolarHealthInspection(result, weather: weather)
        )
    }
}
