import UIKit
import UserNotifications

/// Owns which orientations the app allows right now, and routes tapped local notifications
/// into the shared navigation inbox. It allows every way up but upside down, except while a
/// full-screen view narrows it (see `ScreenOrientation`): iOS only turns the screen to an orientation this
/// mask and the view controller both allow, which is how a video player forces landscape.
final class OrientationDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    @MainActor static var supported: UIInterfaceOrientationMask = .allButUpsideDown

    func application(
        _: UIApplication,
        didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    @MainActor
    func application(
        _: UIApplication, supportedInterfaceOrientationsFor _: UIWindow?
    ) -> UIInterfaceOrientationMask {
        Self.supported
    }

    nonisolated func userNotificationCenter(
        _: UNUserNotificationCenter,
        willPresent _: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound])
    }

    nonisolated func userNotificationCenter(
        _: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        if let raw = response.notification.request.content.userInfo["deepLink"] as? String,
           let url = URL(string: raw) {
            Task { @MainActor in
                BatteryHoldNavigationInbox.shared.send(url)
            }
        }
        completionHandler()
    }
}
