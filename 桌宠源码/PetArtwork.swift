import AppKit

enum PetArtwork {
    static let gold = color(0xFFCB49)
    static let teal = color(0x62E8C6)
    static let red = color(0xFF778F)
    static let neutral = color(0xBFCBC6)
    static let dark = color(0x182728)

    static func color(_ rgb: UInt32, alpha: CGFloat = 1) -> NSColor {
        NSColor(
            srgbRed: CGFloat((rgb >> 16) & 255) / 255,
            green: CGFloat((rgb >> 8) & 255) / 255,
            blue: CGFloat(rgb & 255) / 255,
            alpha: alpha
        )
    }

    static func rect(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) -> CGRect {
        CGRect(x: x, y: y, width: width, height: height)
    }

    static func round(_ frame: CGRect, _ radius: CGFloat, fill: NSColor, stroke: NSColor? = nil, width: CGFloat = 1) {
        let path = NSBezierPath(roundedRect: frame, xRadius: radius, yRadius: radius)
        fill.setFill()
        path.fill()
        if let stroke {
            path.lineWidth = width
            stroke.setStroke()
            path.stroke()
        }
    }

    static func dot(_ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ color: NSColor) {
        color.setFill()
        NSBezierPath(ovalIn: rect(x, y, size, size)).fill()
    }

    // Coordinates are in a 120-point, bottom-up canvas.
    static func drawComputer(light: NSColor, blinking: Bool = false, happy: Bool = false) {
        let edge = color(0x453925)

        round(rect(30, 23, 60, 10), 5, fill: color(0x8A724B), stroke: edge, width: 1.5)
        round(rect(45, 30, 30, 16), 5, fill: color(0xBE9D64), stroke: edge, width: 1.5)

        let shell = rect(10, 40, 100, 66)
        round(shell, 15, fill: edge)
        let bezel = NSBezierPath(roundedRect: shell.insetBy(dx: 2, dy: 2), xRadius: 13, yRadius: 13)
        NSGradient(starting: color(0xFFF1C5), ending: color(0xDFC08A))?.draw(in: bezel, angle: 270)

        round(rect(18, 54, 84, 44), 10, fill: color(0x394038))
        let display = NSBezierPath(roundedRect: rect(20, 56, 80, 40), xRadius: 8, yRadius: 8)
        NSGradient(starting: color(0x294443), ending: color(0x152A2D))?.draw(in: display, angle: 270)
        round(rect(26, 91, 68, 1), 0.5, fill: color(0x8ED6BE, alpha: 0.16))

        let eyeColor = teal
        if blinking {
            round(rect(41, 75, 7, 2), 1, fill: eyeColor)
            round(rect(72, 75, 7, 2), 1, fill: eyeColor)
        } else {
            round(rect(42, 73, 6, 10), 3, fill: eyeColor)
            round(rect(72, 73, 6, 10), 3, fill: eyeColor)
        }
        dot(34, 68, 4, color(0xF2BBA9, alpha: 0.74))
        dot(82, 68, 4, color(0xF2BBA9, alpha: 0.74))

        let smile = NSBezierPath()
        smile.move(to: CGPoint(x: 55, y: 72))
        smile.curve(
            to: CGPoint(x: 65, y: 72),
            controlPoint1: CGPoint(x: 57, y: happy ? 63 : 66),
            controlPoint2: CGPoint(x: 63, y: happy ? 63 : 66)
        )
        smile.lineWidth = 1.8
        smile.lineCapStyle = .round
        eyeColor.setStroke()
        smile.stroke()

        for x in stride(from: 24, through: 42, by: 6) {
            round(rect(CGFloat(x), 47, 3, 1.5), 0.75, fill: color(0xAD8E5A))
        }
        dot(88, 44.5, 8, color(0x6B5740))
        dot(89.5, 46, 5, light)
    }

    static func exportIcon(size: Int, to url: URL) throws {
        let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        )!
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        let transform = NSAffineTransform()
        let scale = CGFloat(size) / 128
        transform.scale(by: scale)
        transform.concat()
        round(rect(5, 5, 118, 118), 27, fill: dark)
        round(rect(7, 7, 114, 114), 25, fill: color(0x213335), stroke: color(0x405855), width: 1)
        let offset = NSAffineTransform()
        offset.translateX(by: 4, yBy: -1)
        offset.concat()
        drawComputer(light: gold, happy: true)
        try bitmap.representation(using: .png, properties: [:])?.write(to: url)
    }
}
