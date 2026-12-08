import CoreGraphics

/// Where everything goes on the full-screen preview. The preview is the largest 5 by 3 frame that leaves
/// black bars for the controls, so nothing sits on the screen itself and nothing hides: the close button, the
/// previous and next buttons, and the screen's position (dots and caption) all live in the bars. A landscape
/// view puts the buttons in the bars beside the preview; a portrait one puts the navigation in the bar below.
struct TrmnlFullScreenLayout: Equatable {
    static let buttonSize: CGFloat = 44
    static let gap: CGFloat = 12
    /// Room for the position's dots and up to three caption lines, in the portrait bar.
    static let positionHeight: CGFloat = 76
    /// The one-line strip under a landscape preview that holds the dots and the caption.
    static let positionStripHeight: CGFloat = 32

    struct Insets: Equatable {
        var leading: CGFloat = 0
        var top: CGFloat = 0
        var trailing: CGFloat = 0
        var bottom: CGFloat = 0
    }

    /// The whole screen, safe areas included.
    let container: CGSize
    var safe = Insets()
    /// Mirrors the side buttons when the layout direction is right-to-left, so previous and next
    /// sit on the sides their flipped chevrons point from. False keeps the physical layout.
    var rightToLeft = false

    private func mirrored(_ rect: CGRect) -> CGRect {
        guard rightToLeft else { return rect }
        return CGRect(x: container.width - rect.maxX, y: rect.minY, width: rect.width, height: rect.height)
    }

    private var gap: CGFloat { Self.gap }
    private var stripGap: CGFloat { 8 }
    private var landscapeStripSpace: CGFloat { stripGap + Self.positionStripHeight }
    private var button: CGFloat { Self.buttonSize }
    var isLandscape: Bool { container.width > container.height }

    var preview: CGRect {
        let width: CGFloat
        if isLandscape {
            let sideBar = max(safe.leading, safe.trailing) + 2 * gap + button
            let room = container.height - safe.top - safe.bottom - 2 * gap - landscapeStripSpace
            width = min(container.width - 2 * sideBar, room * TrmnlPreview.aspectRatio)
        } else {
            width = container.width - 2 * gap
        }
        let size = CGSize(width: max(0, width), height: max(0, width / TrmnlPreview.aspectRatio))
        let originX = (container.width - size.width) / 2
        // Landscape stacks the preview and its strip from the top; portrait centers the preview in its bars.
        let originY = isLandscape ? safe.top + gap : (container.height - size.height) / 2
        return CGRect(x: originX, y: originY, width: size.width, height: size.height)
    }

    var closeButton: CGRect {
        let left = isLandscape ? leftBarButtonX : safe.leading + gap
        return mirrored(CGRect(x: left, y: safe.top + gap, width: button, height: button))
    }

    var previousButton: CGRect {
        mirrored(previousButtonLayout)
    }

    private var previousButtonLayout: CGRect {
        if isLandscape {
            return CGRect(x: leftBarButtonX, y: preview.midY - button / 2, width: button, height: button)
        }
        return CGRect(x: safe.leading + gap, y: bottomBarMidY - button / 2, width: button, height: button)
    }

    var nextButton: CGRect {
        mirrored(nextButtonLayout)
    }

    private var nextButtonLayout: CGRect {
        if isLandscape {
            let bar = preview.maxX ... (container.width - safe.trailing)
            return CGRect(
                x: bar.lowerBound + (bar.upperBound - bar.lowerBound - button) / 2,
                y: preview.midY - button / 2, width: button, height: button)
        }
        return CGRect(
            x: container.width - safe.trailing - gap - button, y: bottomBarMidY - button / 2,
            width: button, height: button)
    }

    var position: CGRect {
        if isLandscape {
            return CGRect(
                x: preview.minX, y: preview.maxY + stripGap, width: preview.width, height: Self.positionStripHeight)
        }
        let left = min(previousButton.maxX, nextButton.maxX) + gap
        let right = max(previousButton.minX, nextButton.minX) - gap
        return CGRect(
            x: left, y: bottomBarMidY - Self.positionHeight / 2, width: max(0, right - left),
            height: Self.positionHeight)
    }

    /// The horizontal start of a button centered in the bar left of a landscape preview, beside the island.
    private var leftBarButtonX: CGFloat {
        safe.leading + (preview.minX - safe.leading - button) / 2
    }

    private var bottomBarMidY: CGFloat {
        let top = preview.maxY
        let bottom = container.height - safe.bottom
        return top + (bottom - top) / 2
    }
}
