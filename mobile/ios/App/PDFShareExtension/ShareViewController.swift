import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let spinner = UIActivityIndicatorView(style: .medium)
        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.accessibilityLabel = "正在儲存 PDF"
        view.addSubview(spinner)
        NSLayoutConstraint.activate([
            spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])
        spinner.startAnimating()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
#if DEBUG
        NSLog("Zorid PDF share extension started")
#endif

        let attachments = (extensionContext?.inputItems as? [NSExtensionItem] ?? [])
            .flatMap { $0.attachments ?? [] }
        let type = UTType.pdf.identifier
        guard attachments.count == 1, let provider = attachments.first,
              provider.hasItemConformingToTypeIdentifier(type) else {
            showFailure()
            return
        }

        // The provider removes its temporary copy when this callback returns.
        provider.loadFileRepresentation(forTypeIdentifier: type) { [weak self] url, error in
            do {
                guard error == nil, let url else { throw SharedPDFQueue.Failure.invalidPDF }
                try SharedPDFQueue.store(url, suggestedName: provider.suggestedName)
                DispatchQueue.main.async { self?.extensionContext?.completeRequest(returningItems: nil) }
            } catch {
#if DEBUG
                let reason = error as NSError
                NSLog("Zorid PDF share extension failed (%@:%ld)", reason.domain, reason.code)
#endif
                DispatchQueue.main.async { self?.showFailure() }
            }
        }
    }

    private var started = false

    private func showFailure() {
        let alert = UIAlertController(
            title: "無法分享 PDF", message: "請選擇 32 MB 以下的 PDF 並重試。", preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "關閉", style: .default) { [weak self] _ in
            self?.extensionContext?.cancelRequest(withError: SharedPDFQueue.Failure.invalidPDF)
        })
        present(alert, animated: true)
    }
}
