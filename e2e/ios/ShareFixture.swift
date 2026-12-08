import UIKit

@main
final class ShareFixture: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.rootViewController = FixtureViewController()
        window.makeKeyAndVisible()
        self.window = window
        return true
    }
}

final class FixtureViewController: UIViewController {
    private var started = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true

        guard let url = Bundle.main.url(forResource: "Zorid fixture", withExtension: "pdf") else {
            fatalError("Missing PDF fixture")
        }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.excludedActivityTypes = [.airDrop, .mail, .message, .copyToPasteboard, .print]
        present(sheet, animated: true)
    }
}
