import SwiftUI

@main
struct LedgerApp: App {
    @State private var store = LedgerStore()

    init() {
        for name in ["LedgerNotoSerifSC", "LedgerInter"] {
            if let font = Bundle.main.url(forResource: name, withExtension: "ttf", subdirectory: "Fonts") {
                CTFontManagerRegisterFontsForURL(font as CFURL, .process, nil)
            }
        }
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environment(store)
                .environment(\.locale, Locale(identifier: "zh_CN"))
                .environment(\.calendar, JournalDate.calendar)
                .tint(.palace)
                .preferredColorScheme(.light)
        }
    }
}
