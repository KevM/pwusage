import SwiftUI

/// The scrub callout, pinned above the plot over the selected time so neither the lines nor the
/// finger hide it: the time and forecast, then each drawn line's power. One row on a phone in
/// landscape; otherwise the values wrap into a 2x2 grid under the time.
struct DayChartCallout: View {
    let readout: DayEnergyPresentation.Readout
    var isSingleRow = false

    /// The callout at its largest, every line and the forecast, for reserving its room above the plot.
    static let placeholder = DayEnergyPresentation.Readout(
        time: "12:55 PM",
        values: DayChartSeries.allCases.map { DayEnergyReadoutValue(series: $0, text: "↓ 88.8 kW") },
        forecast: "88.8 kW"
    )

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        content
            .font(.caption.monospacedDigit())
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            // A solid fill: a material inside a chart annotation renders black.
            .background(Color(uiColor: .secondarySystemBackground), in: shape)
            .overlay(shape.strokeBorder(Color(uiColor: .separator).opacity(0.6), lineWidth: 0.5))
    }

    @ViewBuilder private var content: some View {
        if isSingleRow {
            HStack(spacing: 12) {
                heading
                values(readout.values)
            }
        } else {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 12) { heading }
                Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 2) {
                    GridRow { values(Array(readout.values.prefix(2))) }
                    GridRow { values(Array(readout.values.dropFirst(2))) }
                }
            }
        }
    }

    @ViewBuilder private var heading: some View {
        Text(readout.time).font(.caption.weight(.semibold))
        if let forecast = readout.forecast {
            HStack(spacing: 4) {
                DayChartSwatch(color: DayChartSeries.solar.color.opacity(0.6), style: DayChartSwatch.forecastStyle)
                Text("Forecast").foregroundStyle(.secondary)
                Text(forecast)
            }
            .lineLimit(1)
            .fixedSize()
        }
    }

    private func values(_ values: [DayEnergyReadoutValue]) -> some View {
        ForEach(values, id: \.series) { value in
            HStack(spacing: 4) {
                DayChartSwatch(color: value.series.color, style: value.series.lineStyle)
                Text(value.series.rawValue).foregroundStyle(.secondary)
                Text(value.text)
            }
            .lineLimit(1)
            .fixedSize()
        }
    }
}

/// Which line is which, in the room the callout takes while scrubbing. Where that room is taller
/// than one row (portrait), a hint above it says how to read values.
struct DayChartLegend: View {
    let series: [DayChartSeries]
    let showsForecast: Bool
    var showsHint = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if showsHint {
                Text("Drag across the chart to read each line.")
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            ViewThatFits(in: .horizontal) {
                items(spacing: 12)
                items(spacing: 8).font(.caption2)
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
    }

    private func items(spacing: CGFloat) -> some View {
        HStack(spacing: spacing) {
            ForEach(series, id: \.self) { line in
                item(line.rawValue, swatch: DayChartSwatch(color: line.color, style: line.lineStyle))
            }
            if showsForecast {
                item("Forecast", swatch: DayChartSwatch(
                    color: DayChartSeries.solar.color.opacity(0.6), style: DayChartSwatch.forecastStyle
                ))
            }
        }
    }

    private func item(_ title: String, swatch: DayChartSwatch) -> some View {
        HStack(spacing: 4) {
            swatch
            Text(title)
        }
        .lineLimit(1)
        .fixedSize()
    }
}

/// A short stroke in a line's color and dash, so the legend and callout match the plot.
struct DayChartSwatch: View {
    static let forecastStyle = StrokeStyle(lineWidth: 2, lineCap: .round, dash: [0.5, 3.5])

    let color: Color
    let style: StrokeStyle

    var body: some View {
        Canvas { context, size in
            var path = Path()
            path.move(to: CGPoint(x: 1, y: size.height / 2))
            path.addLine(to: CGPoint(x: size.width - 1, y: size.height / 2))
            context.stroke(path, with: .color(color), style: style)
        }
        .frame(width: 14, height: 6)
    }
}
