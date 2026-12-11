import XCTest

/// Captures the App Store listing screenshots. Run through
/// `bundle exec fastlane ios screenshots`, which supplies the devices, the
/// status bar override and the output folder; outside fastlane `snapshot(_:)`
/// does nothing, but the navigation and waits still run.
@MainActor
final class AppStoreScreenshots: XCTestCase {
    /// Matches `ScreenshotLaunch.argument` in the app; UI tests can't import it.
    private static let screenshotArgument = "-PWUsageScreenshotMode"
    private let timeout: TimeInterval = 20
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        if UIDevice.current.userInterfaceIdiom == .pad {
            XCUIDevice.shared.orientation = .landscapeLeft
        }
        app = XCUIApplication()
        app.launchArguments += [Self.screenshotArgument]
        setupSnapshot(app)
    }

    private func prepareHome() {
        app.launch()
        // Bill and live readings load separately; wait for each placeholder to go.
        XCTAssertTrue(element("home.bill").waitForExistence(timeout: timeout), "Home never finished loading")
        waitFor(label("Battery charge 64 percent"))
        // Today's demo totals follow the clock, so wait for its chart rather than a fixed figure.
        waitFor(element("home.today.chart"))
        dismissHomeOffer()
    }

    /// The tab bar's rate plan offer covers Home's cards. It arrives after
    /// Home has loaded, and only where the system has a tab bar accessory.
    private func dismissHomeOffer() {
        let dismiss = app.buttons["Not now"].firstMatch
        guard dismiss.waitForExistence(timeout: timeout) else { return }
        dismiss.tap()
        XCTAssertTrue(dismiss.waitForNonExistence(timeout: timeout), "The Home offer never left")
    }

    func testIPhoneShots() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "iPhone set only")
        try XCTSkipIf(isDuo, "iPhone standard set only")
        prepareHome()
        snapshot("01-home")
        scrollToToday()
        snapshot("02-home-today")
        captureTabs()
    }

    func testIPadShots() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "iPad set only")
        prepareHome()
        snapshot("01-home")
        captureTabs()
    }

    /// The open Duo is regular width, so Home already shows Live, Today and
    /// the summary cards; it needs the iPad-style list, not 02-home-today.
    func testDuoShots() throws {
        try XCTSkipUnless(isDuo, "Duo set only")
        prepareHome()
        snapshot("01-home")
        captureTabs()
    }

    private func captureTabs() {
        open("Bill")
        // The demo's amount moves with the cycle day; the recorded total's label doesn't.
        waitFor(app.staticTexts["So far"])
        snapshot("03-bill")
        open("Smart Shift")
        // The details row sits at the foot of the page, after the answer has loaded.
        waitFor(label("How this is worked out"))
        waitForStillScreen()
        snapshot("04-smart-shift")
        captureTrips()
        open("Settings")
        waitFor(app.staticTexts["Hill Country Electric"])
        snapshot("06-settings")
        openSolarSystem()
        snapshot("07-solar-system")
    }

    /// The full-screen map with the demo's soccer game picked, so its route is drawn. Tiles and routes come
    /// from Apple, so this shot needs a network.
    private func captureTrips() {
        let seeAll = app.buttons["See all 6 trips"].firstMatch
        XCTAssertTrue(seeAll.waitForExistence(timeout: timeout), "No See all trips row")
        seeAll.tap()
        let trip = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Soccer game")).firstMatch
        XCTAssertTrue(trip.waitForExistence(timeout: timeout), "The trips never loaded")
        trip.tap()
        waitForStillScreen()
        snapshot("05-trips")
        app.buttons["Done"].firstMatch.tap()
        waitFor(label("How this is worked out"))
    }

    /// Map tiles and routes arrive without changing any element, so wait for the picture itself to settle: the
    /// same three times in a row.
    private func waitForStillScreen() {
        let deadline = Date(timeIntervalSinceNow: timeout)
        var last = Data()
        var matches = 0
        while matches < 2, Date() < deadline {
            _ = XCTWaiter.wait(for: [expectation(description: "a moment")], timeout: 1)
            let shot = XCUIScreen.main.screenshot().pngRepresentation
            matches = shot == last ? matches + 1 : 0
            last = shot
        }
    }

    /// The Settings row's label carries the found status, so reach it by
    /// identifier; wait for the details card rather than the screen's title.
    private func openSolarSystem() {
        let row = element("settings.solar-system")
        XCTAssertTrue(row.waitForExistence(timeout: timeout), "No Solar System row")
        row.tap()
        waitFor(app.staticTexts["Total size"])
    }

    /// Scrolls Home until it stops moving, so Today so far, the bill and Smart
    /// Shift are all in view. On a 6.9" iPhone Home is too short to tuck the
    /// whole Live card under the bar, so the bar's live summary may not pin.
    private func scrollToToday() {
        let today = element("home.today")
        let scrollView = app.scrollViews.firstMatch
        for _ in 0 ..< 6 {
            let before = today.frame.minY
            let start = scrollView.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
            let end = scrollView.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
            start.press(forDuration: 0.05, thenDragTo: end)
            if abs(today.frame.minY - before) < 1 { break }
        }
        XCTAssertTrue(today.isHittable, "Today so far isn't on screen")
        XCTAssertTrue(element("home.bill").isHittable, "Current bill isn't on screen")
    }

    /// A tab is a tab bar button on iPhone and a sidebar row on iPad.
    private func open(_ title: String) {
        let candidates = [app.tabBars.buttons[title], app.buttons[title], app.cells[title], app.staticTexts[title]]
        for candidate in candidates where candidate.exists && candidate.isHittable {
            candidate.tap()
            return
        }
        XCTFail("No tab named \(title)")
    }

    /// The Duo is an iPhone idiom, so the idiom alone cannot separate the sets.
    private var isDuo: Bool {
        (ProcessInfo().environment["SIMULATOR_DEVICE_NAME"] ?? "").contains("iPhone Duo")
    }

    private func element(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)[identifier].firstMatch
    }

    private func label(_ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", text)).firstMatch
    }

    private func waitFor(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: timeout), "Timed out waiting for \(element)")
    }
}
