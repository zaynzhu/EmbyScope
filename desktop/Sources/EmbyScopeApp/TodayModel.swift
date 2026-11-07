import Foundation
import Observation
import EmbyScopeCore

@MainActor @Observable
final class TodayModel {
  var result: TodaySnapshot?
  var error: String?
  var loading = false
  var revision = 0
  private var generation = 0
  func clear() {
    generation += 1
    result = nil; error = nil; loading = false
    revision += 1
  }
  func load(_ client: APIClient) async {
    generation += 1
    let request = generation
    loading = true
    defer { if request == generation { loading = false } }
    do {
      let value: TodaySnapshot = try await client.get("api/viewing/today")
      guard !Task.isCancelled, request == generation else { return }
      result = value; error = nil
    } catch {
      guard !Task.isCancelled, request == generation else { return }
      self.error = error.localizedDescription
    }
  }
}
