#if os(iOS)
import Capacitor
import UIKit
import Photos
import UniformTypeIdentifiers

@objc(GuguSharePlugin)
final class GuguSharePlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    let identifier = "GuguSharePlugin"
    let jsName = "GuguShare"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "stage", returnType: CAPPluginReturnPromise), CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise), CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise)]
    private let io = DispatchQueue(label: "app.gugu.save-file")
    private var store: GuguSaveFileStore?
    private var setupError: Error?
    private var active: (CAPPluginCall, GuguSaveFileStore.Entry)?
    private var waiting: [(CAPPluginCall, GuguSaveFileStore.Entry)] = []
    /// The export screen the active save put up: an answer from an earlier one is not this save's.
    private weak var picker: UIDocumentPickerViewController?
    override func load() {
        // Plugin load precedes all staging; this directory never contains user originals.
        do { store = try GuguSaveFileStore(root: FileManager.default.temporaryDirectory.appendingPathComponent("GuguSaveFiles", isDirectory: true)) }
        catch { setupError = error }
    }
    @objc func stage(_ call: CAPPluginCall) {
        io.async {
            let id = call.getString("id") ?? ""
            do {
                guard let store = self.store, self.setupError == nil else { throw GuguSaveFileStore.failure() }
                switch call.getString("op") {
                case "begin":
                    guard let r = call.getObject("revision"), let n = r["size_bytes"] as? NSNumber,
                          n.doubleValue.isFinite, n.doubleValue >= 0, n.doubleValue <= 9_007_199_254_740_991, n.doubleValue.rounded() == n.doubleValue,
                          let name = call.getString("name") else { throw GuguSaveFileStore.failure() }
                    let token = try store.begin(name: name, size: n.int64Value, sha256: r["sha256"] as? String, mime: r["content_type"] as? String ?? "application/octet-stream")
                    call.resolve(["id": token]); return
                case "chunk":
                    guard let text = call.getString("bytes"), text.count <= 699_052, let bytes = Data(base64Encoded: text) else { throw GuguSaveFileStore.failure() }
                    try store.append(id: id, data: bytes)
                case "commit": try store.commit(id: id, sha256: call.getString("sha256"))
                case "abort": try store.remove(id: id)
                default: throw GuguSaveFileStore.failure()
                }
                call.resolve()
            } catch {
                do { try self.store?.remove(id: id) } catch { call.reject("File cleanup failed", "save_cleanup_failed"); return }
                call.reject("File verification failed", "save_verification_failed")
            }
        }
    }
    @objc func save(_ call: CAPPluginCall) {
        io.async {
            let id = call.getString("id") ?? ""
            do {
                guard let store = self.store else { throw GuguSaveFileStore.failure() }
                let entry = try store.take(id: id)
                DispatchQueue.main.async { self.presentSave(call, entry) }
            } catch {
                do { try self.store?.remove(id: id) } catch { call.reject("File cleanup failed", "save_cleanup_failed"); return }
                call.reject("File verification failed", "save_verification_failed")
            }
        }
    }
    /// The system share sheet for verified staged files (and words). Resolves once the sheet is shown, as on Android; the
    /// staged copies are removed when the sheet is done with them.
    @objc func share(_ call: CAPPluginCall) {
        let text = call.getString("text").flatMap { $0.isEmpty ? nil : $0 }
        let ids = (call.getArray("files") ?? []).map { ($0 as? JSObject)?["id"] as? String ?? "" }
        guard text != nil || !ids.isEmpty else { call.reject("Nothing to share", "share_empty"); return }
        io.async {
            var entries: [GuguSaveFileStore.Entry] = []
            do {
                guard let store = self.store else { throw GuguSaveFileStore.failure() }
                for id in ids { entries.append(try store.take(id: id)) }
                DispatchQueue.main.async { self.presentShare(call, text: text, entries) }
            } catch {
                self.release(ids: ids, entries)
                call.reject("File verification failed", "share_verification_failed")
            }
        }
    }
    private func presentShare(_ call: CAPPluginCall, text: String?, _ entries: [GuguSaveFileStore.Entry]) {
        guard let controller = bridge?.viewController, let view = controller.viewIfLoaded, view.window != nil,
              controller.presentedViewController == nil, UIApplication.shared.applicationState == .active else {
            io.async { self.release(ids: [], entries) }
            call.reject("The share sheet could not be shown", "share_unavailable"); return
        }
        let sheet = UIActivityViewController(activityItems: (text.map { [$0] } ?? []) + entries.map { $0.url }, applicationActivities: nil)
        sheet.completionWithItemsHandler = { _, _, _, _ in self.io.async { self.release(ids: [], entries) } }
        // iPad shows the sheet as a popover, which needs an anchor.
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
        sheet.popoverPresentationController?.permittedArrowDirections = []
        controller.present(sheet, animated: true) { call.resolve() }
    }
    /// On `io`. A copy that cannot be removed is logged; the store's root is cleared on the next launch.
    private func release(ids: [String], _ entries: [GuguSaveFileStore.Entry]) {
        let removals: [() throws -> Void] = ids.map { id in { try self.store?.remove(id: id) } } + entries.map { entry in { try self.store?.remove(entry) } }
        for remove in removals {
            do { try remove() } catch { CAPLog.print("GuguShare: staged share copy not removed: \(error.localizedDescription)") }
        }
    }
    /// One save at a time, in the order they were ready: the next waits for the one on screen instead of failing.
    private func presentSave(_ call: CAPPluginCall, _ entry: GuguSaveFileStore.Entry) {
        waiting.append((call, entry))
        presentNext()
    }
    private func presentNext() {
        guard active == nil, !waiting.isEmpty else { return }
        let (call, entry) = waiting.removeFirst()
        active = (call, entry)
        let kind = GuguSaveFileStore.kind(mime: entry.mime, name: entry.url.lastPathComponent)
        guard kind != .file else { exportFile(entry); return }
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            DispatchQueue.main.async {
                if GuguSaveFileStore.destination(kind: kind, photosGranted: status == .authorized || status == .limited) == .photos {
                    let resource: PHAssetResourceType = kind == .video ? .video : .photo
                    PHPhotoLibrary.shared().performChanges({
                        PHAssetCreationRequest.forAsset().addResource(with: resource, fileURL: entry.url, options: nil)
                    }) { saved, _ in
                        DispatchQueue.main.async {
                            // Photos can reject a verified image format (for example SVG).
                            // Keep its verified source until the Files export finishes.
                            if GuguSaveFileStore.destination(kind: kind, photosGranted: true, photosAccepted: saved) == .complete {
                                self.complete(saved: true, error: nil)
                            } else { self.exportFile(entry) }
                        }
                    }
                } else { self.exportFile(entry) }
            }
        }
    }
    private func exportFile(_ entry: GuguSaveFileStore.Entry) {
        // The last screen is still leaving when its answer arrives, and the app may be in the background: wait for both.
        guard let controller = bridge?.viewController, controller.viewIfLoaded?.window != nil,
              controller.presentedViewController == nil, UIApplication.shared.applicationState == .active else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { self.exportFile(entry) }
            return
        }
        let picker = UIDocumentPickerViewController(forExporting: [entry.url], asCopy: true)
        picker.delegate = self
        self.picker = picker
        controller.present(picker, animated: true) { picker.presentationController?.delegate = self }
    }
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard controller === picker else { return }
        complete(saved: !urls.isEmpty, error: urls.isEmpty ? GuguSaveFileStore.failure() : nil)
    }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard controller === picker else { return }
        complete(saved: false, error: nil)
    }
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        guard presentationController.presentedViewController === picker else { return }
        complete(saved: false, error: nil)
    }
    private func complete(saved: Bool, error: Error?) {
        guard let (call, entry) = active else { return }; active = nil; picker = nil
        finish(call, entry, saved: saved, error: error)
        presentNext()
    }
    private func finish(_ call: CAPPluginCall, _ entry: GuguSaveFileStore.Entry, saved: Bool, error: Error?) {
        io.async {
            do {
                guard let store = self.store else { throw GuguSaveFileStore.failure() }
                let result = try store.finish(entry, saved: saved, error: error)
                call.resolve(["saved": result])
            } catch { call.reject("File save failed", "save_failed") }
        }
    }
}
#endif
