import SwiftUI

private struct Scope: Identifiable {
    let id = UUID()
    let title: String
    let category: Category?
    let month: Int
    let annual: Bool
}

struct Statistics: View {
    let book: Book
    let month: Int
    let annual: Bool
    let entries: [Transaction]
    let hidden: Bool
    @Environment(LedgerStore.self) private var store
    @State private var detail: Scope?
    @State private var flow = Flow.expense

    var body: some View {
        let groups = store.journal.ranking(entries, flow: flow)
        VStack(spacing: 14) {
            if annual { monthTrend }
            VStack(alignment: .leading, spacing: 17) {
                HStack {
                    Text("分类统计").font(.heading(19)).foregroundStyle(Color.palace)
                    Spacer()
                    Picker("方向", selection: $flow) {
                        ForEach(Flow.allCases) { Text($0.title).tag($0) }
                    }.pickerStyle(.segmented).frame(width: 132)
                }
                if groups.isEmpty {
                    Text("当前时段还没有" + flow.title + "。").font(.subheadline)
                        .foregroundStyle(Color.tile).padding(.vertical, 39).frame(maxWidth: .infinity)
                } else {
                    RankedRows(groups: groups, flow: flow, hidden: hidden) { row in
                        detail = Scope(title: row.name, category: row.category, month: month, annual: annual)
                    }
                }
            }.card(padding: 20)
                .ledgerChange(flow)
        }.sheet(item: $detail) { scope in
            Breakdown(book: book, scope: scope, hidden: hidden).ledgerSheet()
        }
    }

    private var monthTrend: some View {
        let groups = Dictionary(grouping: entries) { $0.day / 100 % 100 }
        let data = (1...12).map { Totals(groups[$0] ?? []) }
        let peak = max(data.map { max($0.income, $0.expense) }.max() ?? 0, 1)
        return VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("月度收支").font(.heading(18)).foregroundStyle(Color.palace)
                Spacer()
                Text("收入").foregroundStyle(Color.jade)
                Text("支出").foregroundStyle(Color(hex: 0xBB5147))
            }
            HStack(alignment: .bottom, spacing: 3) {
                ForEach(1...12, id: \.self) { number in
                    Button {
                        detail = Scope(title: "\(number)月收支", category: nil,
                                       month: month / 100 * 100 + number, annual: false)
                    } label: {
                        VStack(spacing: 7) {
                            HStack(alignment: .bottom, spacing: 2) {
                                bar(data[number-1].income, peak, .jade)
                                bar(data[number-1].expense, peak, Color(hex: 0xD96958))
                            }.frame(height: 76, alignment: .bottom)
                            Text("\(number)").font(.caption)
                        }.frame(maxWidth: .infinity).contentShape(Rectangle())
                    }
                    .buttonStyle(LedgerPress(scale: 0.94))
                    .accessibilityLabel("\(number)月收支")
                }
            }
        }.card(padding: 20)
    }

    private func bar(_ amount: Int64, _ peak: Int64, _ color: Color) -> some View {
        RoundedRectangle(cornerRadius: 2).fill(amount == 0 || hidden ? Color.rule : color)
            .frame(maxWidth: 7)
            .frame(height: hidden ? 2 : max(2, 76 * CGFloat(amount) / CGFloat(peak)))
    }
}

private struct RankedRows: View {
    let groups: [CategoryTotal]
    let flow: Flow
    let hidden: Bool
    let select: (CategoryTotal) -> Void

    var body: some View {
        let sum = groups.reduce(Int64(0)) { $0 + $1.total }
        ForEach(groups) { row in
            let share = Double(row.total) / Double(sum)
            Button {
                select(row)
            } label: {
                HStack(spacing: 13) {
                    if let category = row.category, category.parentID == nil {
                        Badge(icon: category.icon)
                    }
                    VStack(spacing: 7) {
                        HStack {
                            Text(row.name).font(.body.weight(.medium)).lineLimit(1)
                            Spacer()
                            Text(hidden ? "•••" : String(format: "%.1f%%", share * 100))
                                .font(.footnote).foregroundStyle(Color.tile)
                            Text(Money.text(row.total, concealed: hidden))
                                .font(.figure(16)).lineLimit(1).minimumScaleFactor(0.65)
                        }
                        ProgressView(value: hidden ? 0 : share)
                            .tint(flow == .income ? Color.jade : .palace).background(Color.rule)
                    }
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(Color.tile)
                }
            }.buttonStyle(LedgerPress(scale: 0.985)).foregroundStyle(Color.ink)
        }
    }
}

private struct Breakdown: View {
    let book: Book
    let scope: Scope
    let hidden: Bool
    @Environment(LedgerStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var editing: Transaction?
    @State private var child = SubcategoryFilter.any
    @State private var redirected: String?

    var body: some View {
        let primaryID = redirected ?? scope.category?.id
        let category = primaryID.flatMap { store.journal.categoryIndex[$0] }
        let items = store.journal.entries(in: book, month: scope.month, year: scope.annual)
            .filter { primaryID == nil || $0.category == primaryID }
        let visible = items.filter { child.matches($0.subcategory) }
        let totals = Totals(visible)
        NavigationStack {
            ScrollView {
                VStack(spacing: 12) {
                    HStack {
                        Text("收入 " + Money.text(totals.income, concealed: hidden))
                        Spacer()
                        Text("支出 " + Money.text(totals.expense, concealed: hidden))
                    }.font(.subheadline.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.6)
                        .foregroundStyle(Color.palace).padding(.horizontal, 18)
                    if book == .personal, let category {
                        childRanking(items, category: category)
                    }
                    EntryList(entries: visible, hidden: hidden, empty: "此时段没有符合条件的流水。") { editing = $0 }
                }
            }
            .ledgerChange(child)
            .background(Color.ivory)
            .navigationTitle(book.rawValue + " · " + (category?.name ?? scope.title))
            .onChange(of: store.lastCategoryChange) { _, change in
                guard let change else { return }
                if change.source.id == primaryID {
                    redirected = change.destination?.primary.id
                    child = .any
                } else if child == .exact(change.source.id) {
                    child = .any
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .sheet(item: $editing) { item in EntryEditor(book: book, original: item).ledgerSheet() }
        }
    }

    @ViewBuilder
    private func childRanking(_ entries: [Transaction], category: Category) -> some View {
        switch child {
        case .any:
            let groups = store.journal.ranking(entries, flow: category.flow, parent: category.id)
            if !groups.isEmpty {
                VStack(alignment: .leading, spacing: 17) {
                    Text("二级分类").font(.heading(19)).foregroundStyle(Color.palace)
                    RankedRows(groups: groups, flow: category.flow, hidden: hidden) { row in
                        child = .exact(row.id)
                    }
                }.card(padding: 20)
            }
        case .exact(let id):
            let name = id.flatMap { store.journal.categoryIndex[$0]?.name } ?? Category.unspecified
            HStack {
                Button("全部二级", systemImage: "chevron.left") { child = .any }
                Spacer()
                Text(name).font(.headline)
            }.padding(.horizontal, 18).foregroundStyle(Color.palace)
        }
    }
}
