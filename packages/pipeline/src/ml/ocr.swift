// Text in photos, with macOS's own Vision framework (on this machine, free). Compiled once by ml/ocr.ts.
// Usage: ocr <image>...   Prints one JSON line per image: {"file": ..., "boxes": [[x, y, w, h, confidence, "text"], ...]}
// Boxes are in 0–1 image coordinates with the origin at the TOP left.
import Foundation
import Vision

for path in CommandLine.arguments.dropFirst() {
    var boxes: [[Any]] = []
    let url = URL(fileURLWithPath: path)
    let request = VNRecognizeTextRequest { req, _ in
        for case let obs as VNRecognizedTextObservation in req.results ?? [] {
            guard let top = obs.topCandidates(1).first else { continue }
            let b = obs.boundingBox
            boxes.append([b.minX, 1 - b.maxY, b.width, b.height, top.confidence, top.string])
        }
    }
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    let handler = VNImageRequestHandler(url: url, options: [:])
    try? handler.perform([request])
    let out: [String: Any] = ["file": path, "boxes": boxes]
    if let data = try? JSONSerialization.data(withJSONObject: out), let line = String(data: data, encoding: .utf8) {
        print(line)
    }
}
