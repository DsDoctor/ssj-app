import SwiftUI

private enum Sheet: Identifiable {
    case search, categories, period, create, edit(Transaction)
    var id: String {
        switch self {
        case .search: "search"
        case .categories: "categories"
        case .period: "period"
        case .create: "create"
        case .edit(let item): item.id.uuidString
        }
    }
}

struct ContentView: View {
    @Environment(LedgerStore.self) private var store
    @AppStorage("ledger.concealed") private var hidden = false
    @State private var book = Book.personal
    @State private var month = JournalDate.key(Date()) / 100
    @State private var report = false
    @State private var year = false
    @State private var sheet: Sheet?
    @State private var savedMessage: String?
    @State private var notice: String?
    @State private var filter = LedgerFilter()

    var body: some View {
        VStack(spacing: 0) {
            header
            if let readError = store.readError {
                ContentUnavailableView("无法读取账本", systemImage: "lock", description: Text(readError))
            } else {
                main
                footer
            }
        }
        .frame(maxWidth: 680)
        .frame(maxWidth: .infinity)
        .background(Color.ivory.ignoresSafeArea())
        .overlay(alignment: .bottom) {
            if let notice {
                Label(notice, systemImage: "checkmark.circle")
                    .font(.subheadline.weight(.medium)).foregroundStyle(Color.ivory)
                    .padding(.horizontal, 17).padding(.vertical, 10)
                    .background(Color.palace, in: Capsule())
                    .padding(.bottom, 82)
                    .transition(.opacity.combined(with: .offset(y: 6)))
                    .allowsHitTesting(false)
                    .task(id: notice) {
                        try? await Task.sleep(for: .seconds(1.2))
                        if !Task.isCancelled { self.notice = nil }
                    }
            }
        }
        .ledgerChange(notice)
        .sheet(item: $sheet, onDismiss: {
            notice = savedMessage
            savedMessage = nil
        }) { destination in
            switch destination {
            case .period:
                PeriodSelector(month: $month, annual: report && year)
                    .presentationDetents([.height(335)]).ledgerSheet()
            case .categories:
                CategoryManager(book: book).ledgerSheet()
            case .search:
                SearchSheet(book: book, month: month, hidden: hidden, filter: $filter).ledgerSheet()
            case .create:
                EntryEditor(book: book) { saved in
                    if let saved {
                        savedMessage = "已记账"
                        month = saved.day / 100
                        report = false
                        filter = LedgerFilter()
                    }
                }.ledgerSheet()
            case .edit(let entry):
                EntryEditor(book: book, original: entry) { saved in
                    savedMessage = saved == nil ? "流水已删除" : "流水已更新"
                    if let saved { month = saved.day / 100 }
                }.ledgerSheet()
            }
        }
        .onChange(of: store.journal.categories) { filter.clearDeletedCategories(in: store.journal) }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Menu {
                ForEach(Book.allCases) { candidate in
                    Button {
                        guard book != candidate else { return }
                        book = candidate
                        filter = LedgerFilter()
                        month = JournalDate.key(Date()) / 100
                    } label: {
                        if candidate == book {
                            Label(candidate.rawValue, systemImage: "checkmark")
                        } else {
                            Text(candidate.rawValue)
                        }
                    }
                }
                Divider()
                Button("分类管理", systemImage: "square.grid.2x2") { sheet = .categories }
                Button("选择时间", systemImage: "calendar") { sheet = .period }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "wallet.bifold").font(.system(size: 22))
                    Text(book.rawValue).font(.heading(22)).contentTransition(.opacity).ledgerChange(book)
                    Image(systemName: "chevron.down").font(.system(size: 13, weight: .bold))
                }.frame(minHeight: 44)
            }
            .disabled(store.readError != nil)
            Spacer()
            if store.readError == nil {
                if report {
                    Picker("统计范围", selection: $year) {
                        Text("月度").tag(false)
                        Text("年度").tag(true)
                    }.pickerStyle(.segmented).frame(width: 126)
                } else {
                    Button { sheet = .search } label: {
                        Image(systemName: "magnifyingglass").font(.system(size: 22, weight: .medium))
                            .frame(width: 44, height: 44)
                    }.buttonStyle(LedgerPress()).accessibilityLabel("搜索与筛选")
                }
            }
        }
        .ledgerChange(report)
        .foregroundStyle(Color.palace)
        .padding(.leading, 21).padding(.trailing, 13).frame(minHeight: 54)
    }

    private var main: some View {
        let annual = report && year
        let entries = store.journal.entries(in: book, month: month, year: annual)
        let index = store.journal.categoryIndex
        let visible = report ? entries : entries.filter { filter.matches($0, categories: index) }
        return ScrollView {
            VStack(spacing: 14) {
                BalanceCard(title: annual ? "\(month / 100)年" : JournalDate.title(month),
                            entries: entries, compact: report, hidden: $hidden) {
                    sheet = .period
                } shift: { step in
                    let target = JournalDate.move(month, by: annual ? step * 12 : step)
                    if (1...9999).contains(target / 100) { month = target }
                }
                if report {
                    Statistics(book: book, month: month, annual: year, entries: entries, hidden: hidden)
                } else {
                    if filter != LedgerFilter() {
                        HStack {
                            Button("筛选结果 · \(visible.count) 笔", systemImage: "line.3.horizontal.decrease.circle") { sheet = .search }
                            Spacer()
                            Button("清除筛选") { filter = LedgerFilter() }
                        }.font(.subheadline).padding(.horizontal, 20)
                    }
                    EntryList(entries: visible, hidden: hidden,
                              empty: filter == LedgerFilter() ? "本月还没有流水，点下方「记一笔」开始。" : "没有符合条件的流水。") {
                        sheet = .edit($0)
                    }
                }
            }.padding(.bottom, 6)
            .ledgerChange(filter)
        }
        .ledgerSwap("\(book.id)-\(month)-\(report)-\(year)", offset: report ? 20 : -20)
        .clipped()
    }

    private var footer: some View {
        HStack {
            page("流水", icon: "receipt.fill", selected: !report) { report = false }
            Spacer()
            Button { sheet = .create } label: {
                HStack(spacing: 10) {
                    Image(systemName: "plus").font(.system(size: 20, weight: .semibold)).foregroundStyle(Color.gold)
                    Text("记一笔").font(.system(.body, weight: .semibold)).foregroundStyle(Color.ivory)
                }.frame(maxWidth: 153, minHeight: 50)
                    .background(Color.palace, in: Capsule())
            }.buttonStyle(LedgerPress(scale: 0.95))
            Spacer()
            page("统计", icon: "chart.bar.xaxis", selected: report) { report = true }
        }
        .padding(.horizontal, 35).padding(.top, 11).padding(.bottom, 3)
        .overlay(alignment: .top) { Color(hex: 0xE8D8BF).frame(height: 0.6) }
    }

    private func page(_ text: String, icon: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 3) {
                Image(systemName: icon).font(.system(size: 21, weight: .semibold))
                Text(text).font(.system(size: 14, weight: .semibold))
            }
            .foregroundStyle(selected ? Color.palace : Color(hex: 0x60686A))
            .frame(minWidth: 49, minHeight: 48)
        }
        .buttonStyle(LedgerPress(scale: 0.93))
        .ledgerChange(selected)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

private struct PeriodSelector: View {
    @Binding var month: Int
    let annual: Bool
    @Environment(LedgerStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var year: Int
    @State private var number: Int

    init(month: Binding<Int>, annual: Bool) {
        self._month = month
        self.annual = annual
        _year = State(initialValue: month.wrappedValue / 100)
        _number = State(initialValue: month.wrappedValue % 100)
    }

    var body: some View {
        let current = JournalDate.key(Date())
        let bounds = store.journal.entries.map { $0.day / 10000 } + [current / 10000, month / 100]
        VStack {
            HStack {
                Button(annual ? "今年" : "本月") { month = current / 100; dismiss() }
                Spacer()
                Text(annual ? "选择年份" : "选择月份").font(.headline)
                Spacer()
                Button("确定") { month = year * 100 + number; dismiss() }.bold()
            }.padding(.horizontal, 20)
            HStack {
                Picker("年份", selection: $year) {
                    ForEach(min(1900, bounds.min() ?? 1900)...max(2100, bounds.max() ?? 2100), id: \.self) {
                        Text("\(String($0))年").tag($0)
                    }
                }
                if !annual {
                    Picker("月份", selection: $number) {
                        ForEach(1...12, id: \.self) { Text("\($0)月").tag($0) }
                    }
                }
            }.pickerStyle(.wheel)
        }.presentationBackground(Color.ivory)
    }
}

private struct SearchSheet: View {
    let book: Book
    let month: Int
    let hidden: Bool
    @Binding var filter: LedgerFilter
    @Environment(\.dismiss) private var dismiss
    @Environment(LedgerStore.self) private var store
    @State private var editing: Transaction?

    var body: some View {
        let entries = store.journal.entries(in: book, month: month)
        let categories = store.journal.categories.filter {
            $0.parentID == nil && $0.book == book && (filter.flow == nil || $0.flow == filter.flow)
        }
        let index = store.journal.categoryIndex
        let matches = entries.filter { filter.matches($0, categories: index) }
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                TextField("搜索本月备注或分类", text: $filter.keyword).card(padding: 13)
                Picker("方向", selection: $filter.flow) {
                    Text("全部").tag(Flow?.none)
                    ForEach(Flow.allCases) { Text($0.title).tag(Optional($0)) }
                }.pickerStyle(.segmented).onChange(of: filter.flow) {
                    filter.category = nil
                    filter.subcategory = .any
                }
                HStack {
                    Menu {
                        Button("全部分类") { filter.category = nil }
                        ForEach(categories) { item in
                            Button(item.flow.title + " · " + item.name) { filter.category = item.id }
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Text(filter.category.flatMap { index[$0]?.name } ?? "全部分类").lineLimit(1)
                            Image(systemName: "chevron.down").font(.caption)
                        }
                    }.onChange(of: filter.category) { filter.subcategory = .any }
                    if book == .personal, let parent = filter.category.flatMap({ index[$0] }) {
                        subcategoryPicker(parent, index: index)
                    }
                    Spacer()
                    Text("\(matches.count) 笔").font(.subheadline).foregroundStyle(Color.tile)
                }.padding(.vertical, 6)
                ScrollView {
                    EntryList(entries: matches, hidden: hidden, empty: "本月没有匹配的流水。") { editing = $0 }
                }.scrollDismissesKeyboard(.interactively)
            }
            .ledgerChange(filter)
            .padding(.horizontal, 12).background(Color.ivory)
            .navigationTitle(book.rawValue + " · 搜索").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("重置") { filter = LedgerFilter() } }
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
            .sheet(item: $editing) { entry in EntryEditor(book: book, original: entry).ledgerSheet() }
        }
    }

    private func subcategoryPicker(_ parent: Category, index: [String: Category]) -> some View {
        let items = store.journal.categories(in: book, for: parent.flow, parent: parent.id)
        let title: String
        switch filter.subcategory {
        case .any: title = "全部二级"
        case .exact(let id): title = id.flatMap { index[$0]?.name } ?? Category.unspecified
        }
        return Menu {
            Button("全部二级") { filter.subcategory = .any }
            Button(Category.unspecified) { filter.subcategory = .exact(nil) }
            ForEach(items) { item in
                Button(item.name) { filter.subcategory = .exact(item.id) }
            }
        } label: {
            HStack(spacing: 5) {
                Text(title).lineLimit(1)
                Image(systemName: "chevron.down").font(.caption)
            }
        }
    }
}
