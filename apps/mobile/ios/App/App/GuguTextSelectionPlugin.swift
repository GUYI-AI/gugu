import Capacitor
import UIKit

@objc(GuguTextSelectionPlugin)
public final class GuguTextSelectionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GuguTextSelectionPlugin"
    public let jsName = "GuguTextSelection"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
    ]
    private var active: (id: String, controller: NativeTextSelectionController, call: CAPPluginCall)?

    @objc public func open(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), !id.isEmpty, let text = call.getString("text"),
              let start = call.getInt("start"), let end = call.getInt("end"),
              let title = call.getString("title"), let closeLabel = call.getString("closeLabel"),
              let appearance = call.getObject("appearance"),
              let width = appearance["width"] as? Double, width > 0,
              let height = appearance["height"] as? Double, height > 0,
              let viewportWidth = appearance["viewportWidth"] as? Double, viewportWidth > 0,
              appearance["bubble"] is [String: Any], appearance["clip"] is [String: Any],
              let runs = call.getArray("runs") as? [[String: Any]],
              let paragraphs = call.getArray("paragraphs") as? [[String: Any]],
              let blocks = call.getArray("blocks") as? [[String: Any]],
              start >= 0, start < end, end <= (text as NSString).length else {
            call.reject("Invalid text selection")
            return
        }
        let range = NSRange(location: start, length: end - start)
        guard (text as NSString).rangeOfComposedCharacterSequences(for: range) == range else {
            call.reject("Invalid text boundary")
            return
        }
        DispatchQueue.main.async {
            guard self.active == nil, let presenter = self.bridge?.viewController,
                  presenter.presentedViewController == nil else {
                call.reject("Text selection is already open or unavailable")
                return
            }
            let rich: NativeRichText
            let attributed: NSAttributedString
            do {
                rich = try NativeRichText(text: text, runs: runs, paragraphs: paragraphs, blocks: blocks)
                let scale = presenter.view.bounds.width / CGFloat(viewportWidth)
                guard scale.isFinite, scale > 0 else { call.reject("Native text selection unavailable"); return }
                attributed = try rich.attributed(appearance: appearance, scale: scale)
            } catch { call.reject("Invalid rich text selection"); return }
            let page = NativeTextSelectionController(rich: rich, attributed: attributed, range: range, title: title, closeLabel: closeLabel,
                                                     commentLabel: call.getString("commentLabel"), appearance: appearance)
            page.modalPresentationStyle = .overFullScreen
            page.overrideUserInterfaceStyle = call.getBool("dark") == true ? .dark : .light
            page.onClose = { [weak self, weak page] in self?.finish(id, comment: page?.comment) }
            self.active = (id, page, call)
            presenter.present(page, animated: false)
        }
    }

    @objc public func close(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let active = self.active, active.id == call.getString("id") else { call.resolve(); return }
            active.controller.dismiss(animated: false) {
                self.finish(active.id, comment: nil)
                call.resolve()
            }
        }
    }

    /** Resolves the open call: with the selected words when Comment closed the page. */
    private func finish(_ id: String, comment: String?) {
        guard let active = active, active.id == id else { return }
        self.active = nil
        if let comment = comment { active.call.resolve(["comment": comment]) } else { active.call.resolve() }
    }
}

/** UIKit owns selection, draggable endpoints, the editing menu and copying; Comment, when offered, hands the words back. */
private final class NativeSelectionTextView: UITextView {
    var onCopy: (() -> Void)?
    var onComment: (() -> Void)?
    /** The message's bubble in the page: a touch anywhere on it is the text's, so its padding behaves like its words. */
    var bubble = CGRect.null
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        super.point(inside: point, with: event) || bubble.contains(convert(point, to: superview))
    }
    override func copy(_ sender: Any?) { super.copy(sender); onCopy?() }
    /** A single tap beside a selection collapses it, so inside the message that tap never begins. A tap on the selected words stays UIKit's: it brings their menu back. */
    override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        if let tap = recognizer as? UITapGestureRecognizer, tap.numberOfTapsRequired == 1,
           let selection = selectedTextRange, !selection.isEmpty,
           !selectionRects(for: selection).contains(where: { $0.rect.contains(tap.location(in: self)) }) {
            return false
        }
        return super.gestureRecognizerShouldBegin(recognizer)
    }
    @objc func comment(_ sender: Any?) { onComment?() }
    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        action == #selector(comment(_:)) ? onComment != nil : super.canPerformAction(action, withSender: sender)
    }
}

private final class NativeTextSelectionController: UIViewController, UIGestureRecognizerDelegate, UITextViewDelegate {
    private let body: NativeSelectionTextView
    /** Where the chat shows its messages: the message is not drawn over the title above or the composer below. */
    private let chat = UIView()
    private let storage: NSTextStorage
    private let richLayout: NativeRichLayoutManager
    private let initialAttributed: NSAttributedString
    private let initialRange: NSRange
    private let closeLabel: String
    private let commentLabel: String?
    private let appearance: [String: Any]
    private var selected = false
    var onClose: (() -> Void)?
    /** The selected words, once Comment closed the page. */
    private(set) var comment: String?

    init(rich: NativeRichText, attributed: NSAttributedString, range: NSRange, title: String, closeLabel: String, commentLabel: String?, appearance: [String: Any]) {
        let storage = NSTextStorage()
        let layout = NativeRichLayoutManager()
        layout.blocks = rich.blocks
        layout.paragraphs = rich.paragraphs
        layout.delegate = layout
        let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.widthTracksTextView = true
        container.heightTracksTextView = false
        layout.addTextContainer(container)
        storage.addLayoutManager(layout)
        self.storage = storage
        richLayout = layout
        body = NativeSelectionTextView(frame: .zero, textContainer: container)
        initialAttributed = attributed
        initialRange = range
        self.closeLabel = closeLabel
        self.commentLabel = commentLabel?.isEmpty == false ? commentLabel : nil
        self.appearance = appearance
        super.init(nibName: nil, bundle: nil)
        self.title = title
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        let outside = UITapGestureRecognizer(target: self, action: #selector(closePage))
        outside.delegate = self
        view.addGestureRecognizer(outside)
        // A paragraph is placed by its distance from the top of the text, so every line above it is laid out first.
        richLayout.allowsNonContiguousLayout = false
        body.isEditable = false
        body.isSelectable = true
        body.attributedText = initialAttributed
        body.backgroundColor = .clear
        body.textContainerInset = .zero
        body.textContainer.lineFragmentPadding = 0
        body.onCopy = { [weak self] in _ = self?.closePage() }
        body.delegate = self
        if let label = commentLabel {
            body.onComment = { [weak self] in self?.commentOnSelection() }
            // iOS 15's menu reads UIMenuController's items; iOS 16's menus ask the delegates below.
            if #unavailable(iOS 16.0) { UIMenuController.shared.menuItems = [UIMenuItem(title: label, action: #selector(NativeSelectionTextView.comment(_:)))] }
        }
        body.accessibilityCustomActions = [UIAccessibilityCustomAction(name: closeLabel, target: self, selector: #selector(closePage))]
        body.accessibilityIdentifier = "message-native-text-selection"
        chat.clipsToBounds = true
        view.addSubview(chat)
        chat.addSubview(body)
    }

    /** A web rectangle (CSS pixels) in this page's coordinates. */
    private func pageFrame(_ rect: [String: Any]) -> CGRect {
        let scale = view.bounds.width / (appearance["viewportWidth"] as? Double ?? view.bounds.width)
        return CGRect(x: (rect["x"] as? Double ?? 0) * scale,
                      y: view.safeAreaInsets.top + (rect["y"] as? Double ?? 0) * scale,
                      width: (rect["width"] as? Double ?? view.bounds.width) * scale,
                      height: max(1, (rect["height"] as? Double ?? view.bounds.height) * scale))
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        richLayout.scale = view.bounds.width / (appearance["viewportWidth"] as? Double ?? view.bounds.width)
        if let clip = appearance["clip"] as? [String: Any] { chat.frame = pageFrame(clip) }
        body.frame = view.convert(pageFrame(appearance), to: chat)
        if let bubble = appearance["bubble"] as? [String: Any] { body.bubble = view.convert(pageFrame(bubble), to: chat) }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !selected else { return }
        selected = true
        view.layoutIfNeeded()
        body.becomeFirstResponder()
        body.selectedRange = NSRange(location: initialRange.location, length: 0)
        body.select(nil)
        body.selectedRange = initialRange
        body.contentOffset.y = richLayout.displacement(at: initialRange.location)
        body.layoutIfNeeded()
        guard let selection = body.selectedTextRange else { return }
        let rect = body.firstRect(for: selection)
        if #available(iOS 16.0, *) {
            let menu = UIEditMenuInteraction(delegate: self)
            body.addInteraction(menu)
            menu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: CGPoint(x: rect.midX, y: rect.minY)))
        } else {
            UIMenuController.shared.showMenu(from: body, rect: rect)
        }
    }

    /** Comment first, ahead of the system's actions, on iOS 16's edit menus (the one opened here and the text view's own): the compact menu shows only its first few. */
    @available(iOS 16.0, *)
    fileprivate func withComment(_ suggested: [UIMenuElement]) -> UIMenu {
        guard let label = commentLabel else { return UIMenu(children: suggested) }
        return UIMenu(children: [UIAction(title: label) { [weak self] _ in self?.commentOnSelection() }] + suggested)
    }

    @available(iOS 16.0, *)
    func textView(_ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
        withComment(suggestedActions)
    }

    private func commentOnSelection() {
        let range = body.selectedRange
        guard range.length > 0, let text = body.text else { return }
        comment = (text as NSString).substring(with: range)
        _ = closePage()
    }

    /** Only a tap outside the message closes the page; the text view takes the touches on its bubble. */
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        touch.view?.isDescendant(of: body) != true
    }

    @objc private func closePage() -> Bool {
        dismiss(animated: false) { self.onClose?() }
        return true
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if #unavailable(iOS 16.0), commentLabel != nil { UIMenuController.shared.menuItems = nil }
        if isBeingDismissed { onClose?() }
    }
}

@available(iOS 16.0, *)
extension NativeTextSelectionController: UIEditMenuInteractionDelegate {
    func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]) -> UIMenu? {
        withComment(suggestedActions)
    }
}
