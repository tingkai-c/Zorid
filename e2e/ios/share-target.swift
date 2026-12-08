import Foundation
import ImageIO
import Vision

let url = URL(fileURLWithPath: CommandLine.arguments[1])
let source = CGImageSourceCreateWithURL(url as CFURL, nil)
guard let source, let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    fatalError("Could not read the simulator screenshot")
}

let request = VNRecognizeTextRequest()
try VNImageRequestHandler(cgImage: image).perform([request])
let matches = request.results?.filter {
    $0.topCandidates(1).first?.string == "Zorid"
} ?? []
guard matches.count == 1, let bounds = matches.first?.boundingBox else {
    fatalError("Could not identify the Zorid share action in the simulator screenshot")
}

// The iPhone 17 simulator screenshot uses a 3× scale. Vision returns
// normalized image coordinates measured up from the lower left.
let x = Int(bounds.midX * Double(image.width) / 3)
let y = Int((1 - bounds.midY) * Double(image.height) / 3)
print("\(x) \(y)")
