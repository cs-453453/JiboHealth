import Foundation
import HealthKit

struct HealthOverview: Encodable {
    let day: String
    let steps: Int?
    let restingHeartRate: Int?

    var isEmpty: Bool { steps == nil && restingHeartRate == nil }
}

enum HealthReader {
    private static let store = HKHealthStore()
    private static let steps = HKQuantityType(.stepCount)
    private static let resting = HKQuantityType(.restingHeartRate)

    static var available: Bool { HKHealthStore.isHealthDataAvailable() }

    static func requestAccess() async throws {
        try await store.requestAuthorization(toShare: [], read: [steps, resting])
    }

    static func localDay(_ date: Date) -> String {
        let values = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", values.year ?? 0, values.month ?? 0, values.day ?? 0)
    }

    static func read() async throws -> HealthOverview {
        let now = Date()
        let start = Calendar(identifier: .gregorian).startOfDay(for: now)
        let predicate = HKQuery.predicateForSamples(withStart: start, end: now)
        let stepQuery = HKStatisticsQueryDescriptor(
            predicate: .quantitySample(type: steps, predicate: predicate),
            options: .cumulativeSum
        )
        let heartQuery = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: resting, predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate, order: .reverse)],
            limit: 1
        )
        async let stepResult = readIfAvailable { try await stepQuery.result(for: store) }
        async let heartResult = readIfAvailable { try await heartQuery.result(for: store) }
        let total = try await stepResult?.sumQuantity()?.doubleValue(for: .count())
        let bpm = try await heartResult?.first?.quantity.doubleValue(for: .count().unitDivided(by: .minute()))
        return HealthOverview(day: localDay(now), steps: total.flatMap(rounded), restingHeartRate: bpm.flatMap(rounded))
    }

    private static func readIfAvailable<T>(_ operation: () async throws -> T?) async throws -> T? {
        do {
            return try await operation()
        } catch let error as HKError where error.code == .errorNoData || error.code == .errorAuthorizationDenied {
            return nil
        }
    }

    private static func rounded(_ value: Double) -> Int? {
        Int(exactly: value.rounded())
    }
}
