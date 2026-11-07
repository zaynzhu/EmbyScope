import Foundation
import Observation
import EmbyScopeCore

@MainActor @Observable
final class MonthlyModel {
  var month = ""
  var traktPage = 1
  var doubanPage = 1
  var result: MonthlyReview?
  var error: String?
  var loading = false
  var revision = 0
  private var generation = 0
  private var loadedMonth = ""
  func clear() {
    generation += 1
    month = ""; loadedMonth = ""; traktPage = 1; doubanPage = 1
    result = nil; error = nil; loading = false
  }
  func load(_ client: APIClient) async {
    if loadedMonth != month { loadedMonth = month; result = nil; traktPage = 1; doubanPage = 1 }
    generation += 1
    let request = generation
    let parameters = ["month": month, "timeZone": TimeZone.current.identifier, "traktPage": String(traktPage), "doubanPage": String(doubanPage)]
    loading = true
    defer { if request == generation { loading = false } }
    do {
      let value: MonthlyReview = try await client.get("api/viewing/monthly", query: parameters)
      guard !Task.isCancelled, request == generation, parameters["month"] == month, parameters["traktPage"] == String(traktPage), parameters["doubanPage"] == String(doubanPage) else { return }
      result = value; traktPage = value.trakt.page; doubanPage = value.douban.page
      month = value.month; loadedMonth = value.month; error = nil
    } catch {
      guard !Task.isCancelled, request == generation else { return }
      self.error = error.localizedDescription
    }
  }
}
