import SwiftUI
import VisionKit

@main
struct JiboHealthApp: App {
    var body: some Scene {
        WindowGroup {
            OverviewView()
        }
    }
}

struct OverviewView: View {
    @State private var connection = try? ConnectionStore.load()
    @State private var pending: PairingLink?
    @State private var candidate = try? ConnectionStore.load(candidate: true)
    @State private var busy = false
    @State private var privacy = false
    @State private var scanning = false
    @State private var status: String?
    @State private var requestedAccess = false

    private var subtitle: String {
        if let origin = pending?.origin ?? candidate?.origin {
            return "Check that \(origin) is the address of your Jibo."
        }
        if connection != nil {
            return "Sync when you want Jibo to show today’s overview."
        }
        return "Open Health Overview on Jibo, tap Pair phone, then scan the code with your camera."
    }

    private var pairing: Bool { pending != nil || candidate != nil }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Jibo Health").font(.largeTitle.weight(.bold)).accessibilityAddTraits(.isHeader)
                    Text("Apple Health").font(.headline).foregroundStyle(.secondary)
                }
                .padding(.bottom, 18)

                Text(status ?? (pairing ? "Link this phone?" : connection == nil ? "Pair with Jibo" : "Phone linked"))
                    .font(.title2.weight(.semibold))
                    .accessibilityAddTraits(.isHeader)
                Text(subtitle).foregroundStyle(.secondary)

                if pairing {
                    Button(candidate == nil ? "Link this phone" : "Finish linking") { Task { await pair() } }
                        .buttonStyle(.borderedProminent)
                    Button("Cancel") {
                        pending = nil
                        clearCandidate()
                        status = nil
                    }
                    .buttonStyle(.bordered)
                } else if connection != nil {
                    if HealthReader.available {
                        if !requestedAccess {
                            Button("Allow Apple Health access") { Task { await authorize() } }
                                .buttonStyle(.bordered)
                        }
                        Button("Sync now") { Task { await sync() } }
                            .buttonStyle(.borderedProminent)
                    } else {
                        Text("Apple Health is unavailable on this device.")
                    }
                }
                if !pairing && DataScannerViewController.isSupported {
                    Button("Scan Jibo QR code") {
                        if DataScannerViewController.isAvailable { scanning = true }
                        else { status = "Allow camera access in Settings or scan with the Camera app." }
                    }
                    .buttonStyle(.bordered)
                }
                if busy { ProgressView().accessibilityLabel("Working") }
                Button("Privacy") { privacy = true }
                    .buttonStyle(.plain)
                    .padding(.top, 8)
            }
            .font(.body)
            .controlSize(.large)
            .disabled(busy)
            .padding(28)
            .frame(maxWidth: 540, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background(Color(uiColor: .systemGroupedBackground))
        .tint(Color(uiColor: .systemGreen))
        .onOpenURL(perform: receiveLink)
        .sheet(isPresented: $scanning) {
            NavigationStack {
                JiboScanner { payload in
                    scanning = false
                    if let url = URL(string: payload) { receiveLink(url) }
                } failed: {
                    scanning = false
                    status = "Camera unavailable. Allow access in Settings or use the Camera app."
                }
                .navigationTitle("Scan Jibo QR code")
                .toolbar { Button("Done") { scanning = false } }
            }
        }
        .sheet(isPresented: $privacy) {
            NavigationStack {
                ScrollView {
                    Text("""
                    Jibo Health reads today’s steps and resting heart rate when you tap Sync now.                     The app sends the available results directly to your paired Jibo over Wi-Fi. Jibo holds the latest overview temporarily and can display or read it aloud.

                    Revoke read access in the Health app or disconnect the phone from Jibo.
                    """)
                    .padding(28)
                }
                .navigationTitle("Privacy")
                .toolbar { Button("Done") { privacy = false } }
            }
        }
    }

    private func receiveLink(_ url: URL) {
        guard !busy else { return }
        pending = PairingLink(url)
        if pending != nil { clearCandidate() }
        status = pending == nil ? "Pairing link is invalid. Scan a new code on Jibo." : nil
    }

    private func clearCandidate() {
        candidate = nil
        try? ConnectionStore.clear(candidate: true)
    }

    @MainActor private func pair() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            if candidate == nil, let pending {
                let claimed = try await Bridge.claim(pending)
                try ConnectionStore.save(claimed, candidate: true)
                candidate = claimed
            }
            guard let candidate else { return }
            try await Bridge.confirm(candidate)
            try ConnectionStore.save(candidate)
            connection = candidate
            pending = nil
            clearCandidate()
            status = "Phone linked"
        } catch BridgeError.rejected(410) {
            pending = nil
            clearCandidate()
            status = "Pairing code expired. Scan a new code on Jibo."
        } catch {
            status = "Couldn’t link your phone. Check that Jibo is on the same Wi-Fi with Health Overview open and try again."
        }
    }

    @MainActor private func authorize() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await HealthReader.requestAccess()
            requestedAccess = true
            status = "Ready to sync"
        } catch {
            status = "Couldn’t request Apple Health access."
        }
    }

    @MainActor private func sync() async {
        guard !busy, let connection else { return }
        busy = true
        defer { busy = false }
        do {
            try await HealthReader.requestAccess()
            requestedAccess = true
            let overview = try await HealthReader.read()
            guard !overview.isEmpty else {
                status = "No health data for today. Check your Health access and records."
                return
            }
            guard overview.day == HealthReader.localDay(Date()) else {
                status = "A new day has started. Tap Sync now to send today’s overview."
                return
            }
            try await Bridge.sync(overview, using: connection)
            status = "Overview sent. Jibo can now show or speak your overview."
        } catch BridgeError.rejected(401) {
            try? ConnectionStore.clear()
            self.connection = nil
            status = "Phone is no longer linked. Scan a new code on Jibo."
        } catch {
            status = "Couldn’t sync. Check Apple Health access and that Jibo is on the same Wi-Fi with Health Overview open."
        }
    }
}

private struct JiboScanner: UIViewControllerRepresentable {
    let scanned: (String) -> Void
    let failed: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(scanned: scanned, failed: failed) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
                                                recognizesMultipleItems: false)
        scanner.delegate = context.coordinator
        do { try scanner.startScanning() }
        catch { DispatchQueue.main.async(execute: failed) }
        return scanner
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}
    static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Coordinator) {
        controller.stopScanning()
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let scanned: (String) -> Void
        let failed: () -> Void

        init(scanned: @escaping (String) -> Void, failed: @escaping () -> Void) {
            self.scanned = scanned
            self.failed = failed
        }

        func dataScanner(_ scanner: DataScannerViewController, didAdd added: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in added {
                if case .barcode(let barcode) = item, let payload = barcode.payloadStringValue,
                   URL(string: payload).flatMap(PairingLink.init) != nil {
                    scanner.stopScanning()
                    scanned(payload)
                    return
                }
            }
        }

        func dataScanner(_ scanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            failed()
        }
    }
}
