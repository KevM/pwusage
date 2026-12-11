import PWUsageCore
import SwiftUI

/// The page's title: the open job's name with a chevron, and a menu of every job with its short answer.
/// With one job it is plain text, with none it says "Smart Shift". Once the headline scrolls under the bar,
/// the answer shows in small text under the name.
struct SmartShiftTitleMenu: View {
    struct Item: Equatable, Identifiable {
        let id: String
        let name: String
        let symbol: String
        /// The job's short answer ("Wed at 7:00 PM"); nil when it has none.
        let answer: String?
    }

    nonisolated static let fallbackTitle = "Smart Shift"
    nonisolated static let manageTitle = "Manage Jobs"

    let jobs: [Item]
    let selectedID: String?
    var answerInBar: String?
    let onSelect: (String) -> Void
    let onManage: () -> Void

    /// Items in the home's order, each with its job's `menuLine`.
    nonisolated static func items(jobs: [LoadProfile], answers: [String: SmartShiftAnswer]) -> [Item] {
        jobs.map { job in
            Item(id: job.id, name: job.name, symbol: JobGlyphs.symbol(for: job), answer: answers[job.id]?.menuLine)
        }
    }

    /// The title when it isn't a menu: the job's name for one job, "Smart Shift" for none; nil for a menu.
    nonisolated static func plainTitle(jobs: [Item]) -> String? {
        switch jobs.count {
        case 0: fallbackTitle
        case 1: jobs[0].name
        default: nil
        }
    }

    private var shown: Item? { jobs.first { $0.id == selectedID } ?? jobs.first }

    var body: some View {
        Group {
            if let title = Self.plainTitle(jobs: jobs) {
                label(title, showsChevron: false)
            } else {
                menu
            }
        }
        // On the Mac a full-width title beside the trailing buttons lays the bar out as three stacked
        // rows at launch, until the window is resized. The title keeps its natural width there.
        .frame(maxWidth: ProcessInfo.processInfo.isiOSAppOnMac ? nil : .infinity, alignment: .center)
        .animation(.easeInOut(duration: 0.25), value: answerInBar)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityShowsLargeContentViewer()
    }

    private var menu: some View {
        Menu {
            Picker(selection: Binding(get: { shown?.id ?? "" }, set: { onSelect($0) })) {
                ForEach(jobs) { item in
                    Label {
                        Text(item.answer.map { "\(item.name)\n\($0)" } ?? item.name)
                    } icon: {
                        Image(systemName: item.symbol)
                    }
                    .tag(item.id)
                }
            } label: {
                Text("Job")
            }
            .pickerStyle(.inline)
            Divider()
            Button(Self.manageTitle, systemImage: "gearshape", action: onManage)
        } label: {
            label(shown?.name ?? Self.fallbackTitle, showsChevron: true)
        }
        .buttonStyle(.plain)
        .tint(Color(uiColor: .label))
        .accessibilityLabel(shown?.name ?? Self.fallbackTitle)
        .accessibilityHint("Switches job")
    }

    /// One line for the name, which truncates, and one for the answer. 44 pt tall so it is easy to hit.
    private func label(_ name: String, showsChevron: Bool) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Text(name).font(.headline).lineLimit(1).truncationMode(.tail)
                if showsChevron {
                    Image(systemName: "chevron.down").font(.caption2.weight(.bold)).foregroundStyle(.secondary)
                }
            }
            if let answerInBar {
                Text(answerInBar).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        // An explicit color: inside a Menu label the system re-tints `.primary` with the accent.
        .foregroundStyle(Color(uiColor: .label))
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityAddTraits(.isHeader)
    }
}
