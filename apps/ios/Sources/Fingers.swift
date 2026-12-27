import UIKit

/// What fingers do, depending on whether they touch the page or move a pointer.
struct Hands {
    var pinch: (_ by: CGFloat, _ from: CGPoint, _ to: CGPoint) -> Void
    /// Two fingers that move together. Without it that is a part of the pinch.
    var slide: ((_ from: CGPoint, _ to: CGPoint) -> Void)?
    var move: (_ dx: CGFloat, _ dy: CGFloat, _ from: CGPoint, _ isDragging: Bool) -> Void
    /// A finger that slides right after a tap.
    var drag: (() -> Void)?
    var drop: () -> Void
    var tap: (_ at: CGPoint, _ count: Int) -> Void
    /// Whether what one finger pushed goes on for a while.
    var glides: Bool
}

/// Tells taps, slides and pinches apart, as `apps/web/src/features/browser/fingers.ts` does.
class FingerView: UIView {
    private enum Pair { case undecided, pinch, slide }

    var hands: Hands?

    private var fingers: [UITouch] = []
    private var start = CGPoint.zero
    private var last = CGPoint.zero
    private var began: TimeInterval = 0
    private var lastAt: TimeInterval = 0
    private var lastTap = -TimeInterval.infinity
    private var most = 0
    private var hasMoved = false
    private var isDragging = false
    private var speed = CGPoint.zero
    private var glide: CADisplayLink?
    private var gap: CGFloat = 1
    private var middle = CGPoint.zero
    private var pair = Pair.undecided

    /// How far a finger may shake in a tap.
    private let shake: CGFloat = 10
    /// How far one that is gone within `quick` may slip and still have tapped.
    private let slip: CGFloat = 14
    private let quick: TimeInterval = 0.2
    private let secondTap: TimeInterval = 0.28
    private let longTap: TimeInterval = 0.8

    override init(frame: CGRect) {
        super.init(frame: frame)
        isMultipleTouchEnabled = true
    }

    required init?(coder: NSCoder) { nil }

    override func willMove(toWindow window: UIWindow?) {
        super.willMove(toWindow: window)
        if window == nil { stopGliding() }
    }

    private func apart(_ a: CGPoint, _ b: CGPoint) -> CGFloat { hypot(a.x - b.x, a.y - b.y) }

    private func measurePair() -> (gap: CGFloat, middle: CGPoint) {
        let (a, b) = (fingers[0].location(in: self), fingers[1].location(in: self))
        return (max(1, apart(a, b)), CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2))
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        stopGliding()
        fingers += touches
        most = max(most, fingers.count)
        if fingers.count >= 2 {
            (gap, middle) = measurePair()
            pair = .undecided
            return
        }
        start = fingers[0].location(in: self)
        last = start
        began = fingers[0].timestamp
        lastAt = began
        hasMoved = false
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        if fingers.count >= 2 { moveTwo() } else if most == 1, let finger = fingers.first { moveOne(finger.location(in: self), finger.timestamp) }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) { leave(touches, event?.timestamp ?? lastAt) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { leave(touches, .infinity) }

    private func leave(_ touches: Set<UITouch>, _ time: TimeInterval) {
        fingers.removeAll { touches.contains($0) }
        guard fingers.isEmpty else { return }
        lift(time)
        most = 0
    }

    private func moveTwo() {
        guard let hands else { return }
        let now = measurePair()
        switch pair {
        case .undecided:
            // The first thing two fingers do decides, so that a scroll never wobbles the zoom.
            if abs(now.gap - gap) > 12 { pair = .pinch } else if apart(now.middle, middle) > shake { pair = hands.slide == nil ? .pinch : .slide } else { return }
        case .slide: hands.slide?(middle, now.middle)
        case .pinch: hands.pinch(now.gap / gap, middle, now.middle)
        }
        (gap, middle) = now
    }

    private func moveOne(_ now: CGPoint, _ time: TimeInterval) {
        guard let hands, hasMoved || apart(now, start) >= shake else { return }
        if !hasMoved, let drag = hands.drag, began - lastTap < secondTap {
            isDragging = true
            drag()
        }
        hasMoved = true
        let (dx, dy) = (now.x - last.x, now.y - last.y)
        let passed = max(0.001, time - lastAt)
        speed = CGPoint(x: dx / passed, y: dy / passed)
        hands.move(dx, dy, start, isDragging)
        last = now
        lastAt = time
    }

    private func lift(_ time: TimeInterval) {
        guard let hands else { return }
        if isDragging {
            isDragging = false
            return hands.drop()
        }
        guard most == 1, time.isFinite else { return }
        if hasMoved, time - began > quick || apart(last, start) > slip {
            if hands.glides, time - lastAt < 0.06 { startGliding() }
            return
        }
        guard time - began <= longTap else { return }
        let isSecond = time - lastTap < secondTap
        lastTap = isSecond ? -.infinity : time
        hands.tap(start, isSecond ? 2 : 1)
    }

    private func startGliding() {
        let link = CADisplayLink(target: self, selector: #selector(glideOn))
        link.add(to: .main, forMode: .common)
        glide = link
    }

    private func stopGliding() {
        glide?.invalidate()
        glide = nil
    }

    @objc private func glideOn(_ link: CADisplayLink) {
        let passed = link.targetTimestamp - link.timestamp
        let slower = pow(0.05, passed)
        speed = CGPoint(x: speed.x * slower, y: speed.y * slower)
        guard hypot(speed.x, speed.y) > 20 else { return stopGliding() }
        hands?.move(speed.x * passed, speed.y * passed, start, false)
    }
}
