import Foundation
import Observation
import EmbyScopeCore

@MainActor @Observable
final class ArrivalModel {
  var result: ArrivalList?
  var page = 1
  var loading = false
  var saving = false
  var error: String?
  private var generation = 0
  private var session = 0
  func clear() {
    session += 1; generation += 1
    result = nil; page = 1; loading = false; saving = false; error = nil
  }
  func load(_ client: APIClient) async {
    generation += 1
    let request = generation
    let requestedPage = page
    loading = true
    defer { if request == generation { loading = false } }
    do {
      let value: ArrivalList = try await client.get("api/viewing/arrivals", query: ["page": String(requestedPage)])
      guard !Task.isCancelled, request == generation, requestedPage == page else { return }
      result = value; page = value.page; error = value.error
    } catch {
      guard !Task.isCancelled, request == generation else { return }
      self.error = error.localizedDescription
    }
  }
  func markRead(_ client: APIClient, id: String) async {
    guard !saving else { return }
    saving = true
    generation += 1
    loading = false
    let current = session
    defer { if current == session { saving = false } }
    do {
      let _: OK = try await client.send("api/viewing/arrivals/\(id)", method: "PUT", fields: [:])
      guard current == session, !Task.isCancelled else { return }
      await load(client)
    } catch {
      guard current == session, !Task.isCancelled else { return }
      self.error = error.localizedDescription
    }
  }
  func target(_ client: APIClient, id: String) async -> ArrivalTarget? {
    generation += 1
    let request = generation
    loading = true
    defer { if request == generation { loading = false } }
    do {
      let target: ArrivalTarget = try await client.get("api/viewing/arrivals/\(id)/target")
      guard !Task.isCancelled, request == generation else { return nil }
      error = nil
      return target
    } catch {
      if !Task.isCancelled, request == generation { self.error = error.localizedDescription }
      return nil
    }
  }
}
