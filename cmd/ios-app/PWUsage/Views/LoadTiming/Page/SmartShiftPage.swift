import SwiftUI

/// When the page splits in two. Width only: no size class, idiom or orientation, because most iPhones in
/// landscape still report a compact width and a Mac window or an unfolded phone changes width live.
enum SmartShiftPageLayout {
    /// The content width, inside safe areas and any sidebar, at which the page becomes two columns.
    static let twoColumnMinimumWidth: Double = 640

    /// The scrolling column's coordinate space, for an owner that tracks where a block sits in it.
    static let scrollSpace = "smartShiftPageScroll"

    static func usesTwoColumns(width: Double, isAccessibilitySize: Bool) -> Bool {
        !isAccessibilitySize && width >= twoColumnMinimumWidth
    }
}

private struct SmartShiftTwoColumnsKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// True inside `SmartShiftPage` while it shows two columns, so a block that draws differently there (the
    /// trips with their map) can tell.
    var smartShiftTwoColumns: Bool {
        get { self[SmartShiftTwoColumnsKey.self] }
        set { self[SmartShiftTwoColumnsKey.self] = newValue }
    }
}

/// Draws its content except in two columns while `isHidden`, for a block that moves to the left column there.
struct SmartShiftHiddenInTwoColumns<Content: View>: View {
    let isHidden: Bool
    @ViewBuilder let content: Content
    @Environment(\.smartShiftTwoColumns) private var isWide

    var body: some View {
        if !(isHidden && isWide) { content }
    }
}

/// Order and width split only; the owner supplies the pieces. `primary` is the answer and battery;
/// `supporting` is the trips or the start times; `footer` is the details row.
///
/// One column scrolls primary, supporting, footer in that order. Two columns scroll `primary` and `footer`
/// on the left and show `supporting` on the right, which scrolls only when it doesn't fit. A map there
/// passes `supportingScrolls: false` so dragging it doesn't fight a scroll view. `primary` and its scroll
/// position survive a change of layout. `supporting` is rebuilt, so what the owner needs kept (the picked
/// trip, the map's camera) belongs in the owner, not inside it.
struct SmartShiftPage<Primary: View, WideLeading: View, Supporting: View, Footer: View>: View {
    let supportingScrolls: Bool
    let primary: Primary
    /// Shown in the left column under `primary` in two columns only, for a block whose list moves there while
    /// `supporting` keeps its map.
    let wideLeading: WideLeading
    let supporting: Supporting
    let footer: Footer
    /// Told how far the scrolling column has moved under the bar, so the owner can hand a headline to the bar.
    let onScrollOffsetChange: (Double) -> Void

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    init(
        supportingScrolls: Bool = true, onScrollOffsetChange: @escaping (Double) -> Void = { _ in },
        @ViewBuilder primary: () -> Primary, @ViewBuilder wideLeading: () -> WideLeading,
        @ViewBuilder supporting: () -> Supporting, @ViewBuilder footer: () -> Footer
    ) {
        self.supportingScrolls = supportingScrolls
        self.onScrollOffsetChange = onScrollOffsetChange
        self.primary = primary()
        self.wideLeading = wideLeading()
        self.supporting = supporting()
        self.footer = footer()
    }

    private static var spacing: CGFloat { 14 }
    private static var inset: CGFloat { 20 }

    var body: some View {
        GeometryReader { proxy in
            let isWide = SmartShiftPageLayout.usesTwoColumns(
                width: proxy.size.width, isAccessibilitySize: dynamicTypeSize.isAccessibilitySize)
            layout(isWide: isWide)
                .environment(\.smartShiftTwoColumns, isWide)
                .frame(maxWidth: isWide ? .infinity : SectionTheme.maxContentWidth)
                .frame(maxWidth: .infinity)
        }
    }

    private func layout(isWide: Bool) -> some View {
        let arrangement = isWide
            ? AnyLayout(HStackLayout(alignment: .top, spacing: Self.spacing))
            : AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
        return arrangement {
            ScrollView {
                VStack(alignment: .leading, spacing: Self.spacing) {
                    primary
                    if isWide { wideLeading } else { supporting }
                    footer
                }
                .padding(EdgeInsets(top: Self.inset, leading: Self.inset, bottom: Self.inset,
                                    trailing: isWide ? Self.inset / 2 : Self.inset))
                .coordinateSpace(name: SmartShiftPageLayout.scrollSpace)
            }
            // Measured against the edge below the bar: visibility APIs count content under the
            // translucent bar as on screen, so a headline would seem visible too long.
            .onScrollGeometryChange(for: Double.self) { geometry in
                geometry.contentOffset.y + geometry.contentInsets.top
            } action: { _, visibleTop in
                onScrollOffsetChange(visibleTop)
            }
            if isWide {
                rightColumn
            }
        }
    }

    @ViewBuilder private var rightColumn: some View {
        let padded = VStack(alignment: .leading, spacing: Self.spacing) { supporting }
            .padding(EdgeInsets(top: Self.inset, leading: Self.inset / 2, bottom: Self.inset, trailing: Self.inset))
            .frame(maxWidth: .infinity, alignment: .top)
        if supportingScrolls {
            ScrollView { padded }.scrollBounceBehavior(.basedOnSize)
        } else {
            padded.frame(maxHeight: .infinity, alignment: .top)
        }
    }
}

extension SmartShiftPage where WideLeading == EmptyView {
    init(
        supportingScrolls: Bool = true, onScrollOffsetChange: @escaping (Double) -> Void = { _ in },
        @ViewBuilder primary: () -> Primary, @ViewBuilder supporting: () -> Supporting,
        @ViewBuilder footer: () -> Footer
    ) {
        self.init(
            supportingScrolls: supportingScrolls, onScrollOffsetChange: onScrollOffsetChange, primary: primary,
            wideLeading: { EmptyView() }, supporting: supporting, footer: footer)
    }
}

/// The row that opens the details sheet. Everything the page leaves out lives behind it.
struct SmartShiftDetailsRow: View {
    static let title = "How this is worked out"
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Text(Self.title).font(.subheadline.weight(.medium))
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .frame(minHeight: 44)
            .padding(.horizontal, 17)
            .background(SectionTheme.secondaryGroupedBackground, in: RoundedRectangle(cornerRadius: 20))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(Color.emphasis)
    }
}

/// The page before its answer is known: a clear loading cue in the answer card's spot, and pulsing
/// placeholders in the page's shape below it so nothing jumps when the answer lands. The owner keeps
/// the title and menu.
struct SmartShiftPageLoading: View {
    var showsBattery = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isPulsing = false

    var body: some View {
        SmartShiftPage {
            statusCard
            if showsBattery { block(height: 96) }
        } supporting: {
            block(height: 190)
        } footer: {
            block(height: 44)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading Smart Shift")
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true)) {
                isPulsing = true
            }
        }
    }

    private var statusCard: some View {
        HStack(spacing: 12) {
            ProgressView()
            Text("Loading Smart Shift")
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, minHeight: 96, alignment: .leading)
        .padding(.horizontal, 22)
        .background(SectionTheme.secondaryGroupedBackground, in: RoundedRectangle(cornerRadius: 20))
    }

    private func block(height: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: 20)
            .fill(Color.secondary.opacity(isPulsing ? 0.22 : 0.12))
            .frame(height: height)
    }
}
