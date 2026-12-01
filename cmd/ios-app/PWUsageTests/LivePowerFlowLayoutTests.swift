@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing

@Suite("Live Power Flow Layout Tests")
@MainActor
struct LivePowerFlowLayoutTests {
    private func flow(solar: Double, home: Double, grid: Double, battery: Double) -> DashboardPresentation.PowerFlow {
        DashboardPresentation.powerFlow(
            .init(solarPower: solar, loadPower: home, batteryPower: battery, gridPower: grid,
                  sourceTime: .now, isUnavailable: false)
        )
    }

    @Test("Idle cards keep common flow scenarios compact; narrow and accessibility layouts expand")
    func compactAndAdaptiveLayouts() throws {
        let scenarios: [(String, DashboardPresentation.PowerFlow)] = [
            ("solar-battery", flow(solar: 754, home: 1064, grid: 0, battery: 310)),
            ("grid-charging", flow(solar: 0, home: 1000, grid: 3000, battery: -2000)),
            ("night", flow(solar: 0, home: 1000, grid: 0, battery: 1000))
        ]
        for (name, flow) in scenarios {
            let compact = try render(flow, width: 330, typeSize: .large, name: name)
            #expect(compact.height < 300)
            let narrow = try render(flow, width: 250, typeSize: .large, name: name + "-narrow")
            #expect(narrow.height > compact.height)
            let accessible = try render(flow, width: 330, typeSize: .accessibility2, name: name + "-accessibility")
            #expect(accessible.height > narrow.height)
        }
    }

    @Test("Sparkline backgrounds keep tile geometry unchanged")
    func sparklinesPreserveLayoutGeometry() throws {
        let middayFlow = flow(solar: 4180, home: 1260, grid: 0, battery: -2920)
        let sparklines = PowerSparklines(
            solar: PowerSparkline(kilowatts: [1.4, 2.0, 2.8, 3.5, 4.0, 4.2]),
            home: PowerSparkline(kilowatts: [0.6, 0.8, 1.5, 1.1, 1.2, 1.26]),
            grid: PowerSparkline(kilowatts: [0.4, 0.2, 0.0, 0.0, 0.0, 0.0]),
            battery: PowerSparkline(kilowatts: [0.8, 1.2, 1.3, 2.4, 2.8, 2.92])
        )
        let plain = try render(middayFlow, width: 330, typeSize: .large, name: "midday-plain")
        let withSparklines = try render(
            middayFlow, sparklines: sparklines, width: 330, typeSize: .large, name: "midday-sparklines"
        )
        #expect(withSparklines == plain)
    }

    @Test("Today so far tiles render isolated day-so-far sparklines without shifting geometry")
    func todayTilesWithSparklines() throws {
        let midday = Calendar.current.date(bySettingHour: 12, minute: 30, second: 0, of: .now) ?? .now
        let day = DemoFixtures.todayFlowDay(asOf: midday)
        let forecast = sampleForecast(dayStart: day.dayStart)
        let baseTiles = TodayEnergyPresentation.tiles(
            homeKwh: 18.4, solarKwh: 14.8, gridNetKwh: -3.2, batteryNetKwh: -4.1
        )
        let sparklineTiles = TodayEnergyPresentation.applying(
            .daySoFar(day: day, solarForecast: forecast), to: baseTiles
        )
        let plain = try renderToday(baseTiles, name: "today-plain")
        let withSparklines = try renderToday(sparklineTiles, name: "today-sparklines")
        #expect(withSparklines == plain)
    }

    @Test("Full Live power card renders battery charge sparkline beside percentage")
    func liveCardWithBatteryChargeSparkline() throws {
        let midday = Calendar.current.date(bySettingHour: 13, minute: 30, second: 0, of: .now) ?? .now
        let day = DemoFixtures.todayFlowDay(asOf: midday)
        let forecast = sampleForecast(dayStart: day.dayStart)
        let chargeSparkline = try #require(PowerSparklines.batteryCharge(day: day))
        let flowSparklines = PowerSparklines.recent(day: day, solarForecast: forecast)
        let middayFlow = flow(solar: 4180, home: 1260, grid: 0, battery: -2920)

        let card = StatusCard {
            VStack(alignment: .leading, spacing: 18) {
                HStack(alignment: .center, spacing: 12) {
                    HStack(alignment: .center, spacing: 12) {
                        Text("100%")
                            .font(.system(.largeTitle, design: .rounded, weight: .bold))
                            .monospacedDigit()
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                        Image(systemName: "battery.100percent")
                            .font(.system(size: 44, weight: .bold))
                            .foregroundStyle(Color.green)
                            .fixedSize()
                    }
                    .layoutPriority(1)
                    Spacer(minLength: 8)
                    BatteryChargeSparkline(values: chargeSparkline.values)
                }
                Divider()
                LivePowerFlowCards(flow: middayFlow, sparklines: flowSparklines)
            }
        }
        let renderer = ImageRenderer(content: card
            .frame(width: 362)
            .padding(16)
            .background(Color(uiColor: .systemGroupedBackground)))
        let image = try #require(renderer.uiImage)
        let data = try #require(image.pngData())
        let output = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("power-flow-live-card.png")
        try data.write(to: output)
        print("Power flow render: \(output.path)")
        #expect(image.size.height > 200)
    }

    private func sampleForecast(dayStart: Date) -> [SolarForecastInterval] {
        (0 ..< 48).map { halfHour in
            let start = dayStart.addingTimeInterval(Double(halfHour) * 1800)
            let hour = Double(halfHour) * 0.5 + 0.25
            let watts = (6.5 ... 18.5).contains(hour) ? 6.2 * pow(sin((hour - 6.5) / 12 * .pi), 1.3) : 0
            return SolarForecastInterval(periodStart: start, periodEnd: start.addingTimeInterval(1800), powerKw: watts)
        }
    }

    private func renderToday(_ tiles: [MetricTile], name: String) throws -> CGSize {
        let grid = LazyVGrid(
            columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)],
            spacing: 10
        ) {
            ForEach(tiles.indices, id: \.self) { tiles[$0] }
        }
        let renderer = ImageRenderer(content: grid
            .frame(width: 330)
            .padding(16)
            .background(Color(uiColor: .secondarySystemGroupedBackground)))
        let image = try #require(renderer.uiImage)
        let data = try #require(image.pngData())
        let output = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("power-flow-\(name).png")
        try data.write(to: output)
        print("Power flow render: \(output.path)")
        return image.size
    }

    private func render(_ flow: DashboardPresentation.PowerFlow,
                        sparklines: PowerSparklines = .empty,
                        width: CGFloat,
                        typeSize: DynamicTypeSize, name: String) throws -> CGSize {
        let renderer = ImageRenderer(content: LivePowerFlowCards(flow: flow, sparklines: sparklines)
            .environment(\.dynamicTypeSize, typeSize)
            .frame(width: width)
            .padding(16)
            .background(Color(uiColor: .secondarySystemGroupedBackground)))
        let image = try #require(renderer.uiImage)
        let data = try #require(image.pngData())
        let output = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("power-flow-\(name).png")
        try data.write(to: output)
        print("Power flow render: \(output.path)")
        return image.size
    }
}
