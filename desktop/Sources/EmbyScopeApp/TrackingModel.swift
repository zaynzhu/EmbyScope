import Foundation
import Observation
import EmbyScopeCore

@MainActor @Observable
final class TrackingModel {
  var result: TrackingList?
  var query = ""
  var page = 1
  var loading = false
  var saving = false
  var error: String?
  var actionError: String?
  var revision = 0
  private var generation = 0
  private var actionGeneration = 0
  private var loadedQuery = ""

  func clear() {
    generation += 1; actionGeneration += 1; revision += 1
    result = nil; error = nil; actionError = nil; loading = false; saving = false
    query = ""; loadedQuery = ""; page = 1
  }
  func load(_ client: APIClient) async {
    if query != loadedQuery { page = 1; result = nil; loadedQuery = query }
    generation += 1
    let request = generation
    let filters = [query, String(page)]
    loading = true
    defer { if request == generation { loading = false } }
    do {
      let value: TrackingList = try await client.get("api/viewing/tracking", query: ["q": query, "page": String(page)])
      guard !Task.isCancelled, request == generation, filters == [query, String(page)] else { return }
      result = value; page = value.page; error = nil
    } catch {
      guard !Task.isCancelled, request == generation else { return }
      self.error = error.localizedDescription
    }
  }
  func follow(_ client: APIClient, key: String, enabled: Bool) async -> TrackingState? {
    guard !saving else { return nil }
    actionGeneration += 1
    let request = actionGeneration
    saving = true
    defer { if request == actionGeneration { saving = false } }
    do {
      let value: TrackingState = try await client.send("api/viewing/tracking", method: "PUT", fields: ["key": key, "following": enabled])
      guard !Task.isCancelled, request == actionGeneration else { return nil }
      actionError = nil; revision += 1
      return value
    } catch {
      guard !Task.isCancelled, request == actionGeneration else { return nil }
      actionError = error.localizedDescription
      return nil
    }
  }
  func readEpisodes(_ client: APIClient, item: Media) async {
    guard !saving else { return }
    actionGeneration += 1
    let request = actionGeneration
    saving = true
    defer { if request == actionGeneration { saving = false } }
    do {
      let _: OK = try await client.send("api/episode-audit/refresh", fields: ["serverId": item.serverId, "seriesId": item.id])
      guard !Task.isCancelled, request == actionGeneration else { return }
      actionError = nil; revision += 1
    } catch {
      guard !Task.isCancelled, request == actionGeneration else { return }
      actionError = error.localizedDescription
    }
  }
}
