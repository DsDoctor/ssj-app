import SwiftUI

enum EntryType: String, CaseIterable, Identifiable, Codable {
    case expense
    case income

    var id: String { rawValue }

    var title: String {
        switch self {
        case .expense: "支出"
        case .income: "收入"
        }
    }
}

struct LedgerEntry: Identifiable, Codable, Equatable {
    var id: UUID
    var typeRaw: String
    var amount: Double
    var primaryCategoryId: String
    var primaryCategoryName: String
    var secondaryCategoryId: String
    var secondaryCategoryName: String
    var date: Date
    var note: String
    var createdAt: Date
    var updatedAt: Date

    init(
        id: UUID = UUID(),
        type: EntryType,
        amount: Double,
        primaryCategoryId: String,
        primaryCategoryName: String,
        secondaryCategoryId: String,
        secondaryCategoryName: String,
        date: Date,
        note: String = ""
    ) {
        self.id = id
        self.typeRaw = type.rawValue
        self.amount = amount
        self.primaryCategoryId = primaryCategoryId
        self.primaryCategoryName = primaryCategoryName
        self.secondaryCategoryId = secondaryCategoryId
        self.secondaryCategoryName = secondaryCategoryName
        self.date = date
        self.note = note
        self.createdAt = Date()
        self.updatedAt = Date()
    }

    var type: EntryType {
        EntryType(rawValue: typeRaw) ?? .expense
    }
}

struct Category: Identifiable, Codable, Equatable {
    var id: String
    var name: String
    var typeRaw: String
    var level: Int
    var parentId: String?
    var iconName: String
    var colorName: String
    var sortOrder: Int

    init(
        id: String,
        name: String,
        type: EntryType,
        level: Int,
        parentId: String? = nil,
        iconName: String,
        colorName: String,
        sortOrder: Int
    ) {
        self.id = id
        self.name = name
        self.typeRaw = type.rawValue
        self.level = level
        self.parentId = parentId
        self.iconName = iconName
        self.colorName = colorName
        self.sortOrder = sortOrder
    }

    var type: EntryType {
        EntryType(rawValue: typeRaw) ?? .expense
    }
}

final class AppStore: ObservableObject {
    @Published var entries: [LedgerEntry] = [] {
        didSet { saveEntries() }
    }

    let categories: [Category] = DefaultCategories.all

    private let entriesKey = "ssj.entries.v1"

    init() {
        loadEntries()
    }

    func addEntry(_ entry: LedgerEntry) {
        entries.insert(entry, at: 0)
    }

    func deleteEntries(at offsets: IndexSet) {
        entries.remove(atOffsets: offsets)
    }

    func deleteEntry(_ entry: LedgerEntry) {
        entries.removeAll { $0.id == entry.id }
    }

    private func loadEntries() {
        guard let data = UserDefaults.standard.data(forKey: entriesKey) else { return }
        entries = (try? JSONDecoder().decode([LedgerEntry].self, from: data)) ?? []
    }

    private func saveEntries() {
        guard let data = try? JSONEncoder().encode(entries) else { return }
        UserDefaults.standard.set(data, forKey: entriesKey)
    }
}

struct ContentView: View {
    @StateObject private var store = AppStore()
    @State private var selectedTab = 0

    var body: some View {
        TabView(selection: $selectedTab) {
            BillsHomeView {
                selectedTab = 1
            }
                .tabItem {
                    Label("账单", systemImage: "list.bullet.rectangle")
                }
                .tag(0)

            EntryEditorView()
                .tabItem {
                    Label("记账", systemImage: "plus.circle.fill")
                }
                .tag(1)

            ReportsView()
                .tabItem {
                    Label("报告", systemImage: "chart.bar.xaxis")
                }
                .tag(2)
        }
        .tint(.ssjGreen)
        .environmentObject(store)
    }
}

struct BillsHomeView: View {
    @EnvironmentObject private var store: AppStore
    let onAddEntry: () -> Void

    private var currentMonthEntries: [LedgerEntry] {
        store.entries.filter { Calendar.current.isDate($0.date, equalTo: Date(), toGranularity: .month) }
    }

    private var recentEntries: [LedgerEntry] {
        Array(store.entries.prefix(10))
    }

    var body: some View {
        NavigationStack {
            ZStack(alignment: .bottom) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        MonthSummaryCard(entries: currentMonthEntries)

                        SectionHeader(title: "最近账单", subtitle: "2026年5月")

                        if recentEntries.isEmpty {
                            EmptyStateView()
                        } else {
                            VStack(spacing: 0) {
                                ForEach(recentEntries) { entry in
                                    EntryRow(entry: entry)
                                        .contextMenu {
                                            Button(role: .destructive) {
                                                store.deleteEntry(entry)
                                            } label: {
                                                Label("删除", systemImage: "trash")
                                            }
                                        }

                                    if entry.id != recentEntries.last?.id {
                                        Divider()
                                            .padding(.leading, 52)
                                    }
                                }
                            }
                            .background(.background)
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                        }
                    }
                    .padding(16)
                    .padding(.bottom, 84)
                }

                Button(action: onAddEntry) {
                    Image(systemName: "plus")
                        .font(.system(size: 24, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 60, height: 60)
                        .background(Color.ssjGreen)
                        .clipShape(Circle())
                        .shadow(color: Color.ssjGreen.opacity(0.28), radius: 14, x: 0, y: 8)
                }
                .accessibilityLabel("记一笔")
                .padding(.bottom, 20)
            }
            .background(Color.ssjBackground)
            .navigationTitle("SSJ")
        }
    }
}

struct EntryEditorView: View {
    @EnvironmentObject private var store: AppStore

    @State private var type: EntryType = .expense
    @State private var amountText = ""
    @State private var selectedPrimaryId = ""
    @State private var selectedSecondaryId = ""
    @State private var date = Date()
    @State private var note = ""
    @State private var showingSaved = false

    private var primaryCategories: [Category] {
        store.categories.filter { $0.type == type && $0.level == 1 }
    }

    private var secondaryCategories: [Category] {
        store.categories.filter { $0.type == type && $0.level == 2 && $0.parentId == selectedPrimaryId }
    }

    private var canSave: Bool {
        normalizedAmount != nil && selectedPrimary != nil && selectedSecondary != nil
    }

    private var normalizedAmount: Double? {
        let text = amountText.replacingOccurrences(of: ",", with: ".")
        guard let value = Double(text), value > 0 else { return nil }
        return value
    }

    private var selectedPrimary: Category? {
        primaryCategories.first { $0.id == selectedPrimaryId }
    }

    private var selectedSecondary: Category? {
        secondaryCategories.first { $0.id == selectedSecondaryId }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Picker("类型", selection: $type) {
                        ForEach(EntryType.allCases) { type in
                            Text(type.title).tag(type)
                        }
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: type) { _, _ in
                        selectDefaults()
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        Text("金额")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)

                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text("¥")
                                .font(.title2.weight(.semibold))
                                .foregroundStyle(.secondary)

                            TextField("0.00", text: $amountText)
                                .keyboardType(.decimalPad)
                                .font(.system(size: 44, weight: .semibold, design: .rounded))
                        }
                        .padding(16)
                        .background(.background)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                    }

                    CategoryPickerSection(
                        title: "一级分类",
                        categories: primaryCategories,
                        selection: $selectedPrimaryId
                    )
                    .onChange(of: selectedPrimaryId) { _, _ in
                        selectedSecondaryId = secondaryCategories.first?.id ?? ""
                    }

                    CategoryPickerSection(
                        title: "二级分类",
                        categories: secondaryCategories,
                        selection: $selectedSecondaryId,
                        compact: true
                    )

                    VStack(spacing: 0) {
                        DatePicker("日期", selection: $date, displayedComponents: .date)
                            .padding(.vertical, 12)

                        Divider()

                        TextField("备注，可选", text: $note)
                            .padding(.vertical, 14)
                    }
                    .padding(.horizontal, 14)
                    .background(.background)
                    .clipShape(RoundedRectangle(cornerRadius: 8))

                    Button {
                        saveEntry()
                    } label: {
                        Text("保存")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(type == .expense ? Color.ssjCoral : Color.ssjGreen)
                    .disabled(!canSave)
                }
                .padding(16)
            }
            .background(Color.ssjBackground)
            .navigationTitle("记一笔")
            .task {
                selectDefaults()
            }
            .alert("已保存", isPresented: $showingSaved) {
                Button("好") {}
            }
        }
    }

    private func selectDefaults() {
        if selectedPrimary == nil {
            selectedPrimaryId = primaryCategories.first?.id ?? ""
        }

        if selectedSecondary == nil {
            selectedSecondaryId = secondaryCategories.first?.id ?? ""
        }
    }

    private func saveEntry() {
        guard let amount = normalizedAmount,
              let primary = selectedPrimary,
              let secondary = selectedSecondary else {
            return
        }

        let entry = LedgerEntry(
            type: type,
            amount: amount,
            primaryCategoryId: primary.id,
            primaryCategoryName: primary.name,
            secondaryCategoryId: secondary.id,
            secondaryCategoryName: secondary.name,
            date: date,
            note: note.trimmingCharacters(in: .whitespacesAndNewlines)
        )

        store.addEntry(entry)
        amountText = ""
        note = ""
        date = Date()
        showingSaved = true
    }
}

struct ReportsView: View {
    @EnvironmentObject private var store: AppStore

    private var monthEntries: [LedgerEntry] {
        store.entries.filter { Calendar.current.isDate($0.date, equalTo: Date(), toGranularity: .month) }
    }

    private var expenseEntries: [LedgerEntry] {
        monthEntries.filter { $0.type == .expense }
    }

    private var primaryExpenseGroups: [(name: String, total: Double, children: [(name: String, total: Double)])] {
        let grouped = Dictionary(grouping: expenseEntries, by: \.primaryCategoryName)

        return grouped.map { primaryName, entries in
            let secondaries = Dictionary(grouping: entries, by: \.secondaryCategoryName)
                .map { name, entries in
                    (name: name, total: entries.reduce(0) { $0 + $1.amount })
                }
                .sorted { $0.total > $1.total }

            return (
                name: primaryName,
                total: entries.reduce(0) { $0 + $1.amount },
                children: secondaries
            )
        }
        .sorted { $0.total > $1.total }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    MonthSummaryCard(entries: monthEntries)

                    SectionHeader(title: "分类排行", subtitle: "月度")

                    if primaryExpenseGroups.isEmpty {
                        EmptyStateView(message: "记几笔账后，这里会显示分类报告。")
                    } else {
                        VStack(spacing: 14) {
                            ForEach(primaryExpenseGroups, id: \.name) { group in
                                CategoryReportRow(
                                    name: group.name,
                                    total: group.total,
                                    maxTotal: primaryExpenseGroups.first?.total ?? group.total,
                                    children: group.children
                                )
                            }
                        }
                    }
                }
                .padding(16)
            }
            .background(Color.ssjBackground)
            .navigationTitle("报告")
        }
    }
}

struct MonthSummaryCard: View {
    let entries: [LedgerEntry]

    private var expense: Double {
        entries.filter { $0.type == .expense }.reduce(0) { $0 + $1.amount }
    }

    private var income: Double {
        entries.filter { $0.type == .income }.reduce(0) { $0 + $1.amount }
    }

    private var balance: Double {
        income - expense
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text("本月结余")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)

                    Text(balance.currencyText)
                        .font(.system(size: 34, weight: .bold, design: .rounded))
                }

                Spacer()
            }

            HStack(spacing: 12) {
                SummaryPill(title: "本月支出", value: expense.currencyText, tint: .ssjCoral)
                SummaryPill(title: "本月收入", value: income.currencyText, tint: .ssjGreen)
            }
        }
        .padding(18)
        .background(.background)
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }
}

struct SummaryPill: View {
    let title: String
    let value: String
    let tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(value)
                .font(.headline)
                .foregroundStyle(tint)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(tint.opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }
}

struct EntryRow: View {
    let entry: LedgerEntry

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: entry.type == .expense ? "arrow.up.right" : "arrow.down.left")
                .font(.headline)
                .foregroundStyle(entry.type == .expense ? Color.ssjCoral : Color.ssjGreen)
                .frame(width: 40, height: 40)
                .background((entry.type == .expense ? Color.ssjCoral : Color.ssjGreen).opacity(0.1))
                .clipShape(RoundedRectangle(cornerRadius: 8))

            VStack(alignment: .leading, spacing: 4) {
                Text("\(entry.primaryCategoryName) · \(entry.secondaryCategoryName)")
                    .font(.subheadline.weight(.semibold))

                Text(entry.note.isEmpty ? entry.date.shortDateText : "\(entry.note) · \(entry.date.shortDateText)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Spacer()

            Text((entry.type == .expense ? "-" : "+") + entry.amount.currencyText)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(entry.type == .expense ? Color.primary : Color.ssjGreen)
        }
        .padding(12)
    }
}

struct CategoryPickerSection: View {
    let title: String
    let categories: [Category]
    @Binding var selection: String
    var compact = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.subheadline)
                .foregroundStyle(.secondary)

            LazyVGrid(columns: [GridItem(.adaptive(minimum: compact ? 82 : 92), spacing: 10)], spacing: 10) {
                ForEach(categories) { category in
                    Button {
                        selection = category.id
                    } label: {
                        VStack(spacing: compact ? 4 : 8) {
                            if !compact {
                                Image(systemName: category.iconName)
                                    .font(.headline)
                            }

                            Text(category.name)
                                .font(.subheadline.weight(selection == category.id ? .semibold : .regular))
                                .lineLimit(1)
                                .minimumScaleFactor(0.75)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, compact ? 9 : 12)
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(selection == category.id ? .white : .primary)
                    .background(selection == category.id ? Color.ssjGreen : Color.white)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                }
            }
        }
    }
}

struct CategoryReportRow: View {
    let name: String
    let total: Double
    let maxTotal: Double
    let children: [(name: String, total: Double)]

    private var ratio: Double {
        guard maxTotal > 0 else { return 0 }
        return total / maxTotal
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(name)
                    .font(.headline)
                Spacer()
                Text(total.currencyText)
                    .font(.headline)
            }

            GeometryReader { proxy in
                RoundedRectangle(cornerRadius: 3)
                    .fill(Color.ssjCoral.opacity(0.15))
                    .overlay(alignment: .leading) {
                        RoundedRectangle(cornerRadius: 3)
                            .fill(Color.ssjCoral)
                            .frame(width: proxy.size.width * ratio)
                    }
            }
            .frame(height: 8)

            VStack(spacing: 8) {
                ForEach(children, id: \.name) { child in
                    HStack {
                        Text(child.name)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Spacer()
                        Text(child.total.currencyText)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
        .padding(14)
        .background(.background)
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }
}

struct SectionHeader: View {
    let title: String
    let subtitle: String

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title)
                .font(.headline)
            Spacer()
            Text(subtitle)
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
    }
}

struct EmptyStateView: View {
    var message = "还没有账单，先去记一笔。"

    var body: some View {
        Text(message)
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 32)
            .background(.background)
            .clipShape(RoundedRectangle(cornerRadius: 8))
    }
}

enum DefaultCategories {
    static let all: [Category] = {
        var categories: [Category] = []
        var order = 0

        func addPrimary(_ id: String, _ name: String, _ type: EntryType, _ icon: String, _ color: String, _ children: [String]) {
            categories.append(Category(id: id, name: name, type: type, level: 1, iconName: icon, colorName: color, sortOrder: order))
            order += 1

            for child in children {
                let childId = "\(id).\(child)"
                categories.append(Category(id: childId, name: child, type: type, level: 2, parentId: id, iconName: icon, colorName: color, sortOrder: order))
                order += 1
            }
        }

        addPrimary("expense.food", "餐饮", .expense, "fork.knife", "coral", ["正餐", "甜点饮料", "食品购物", "外卖", "聚餐"])
        addPrimary("expense.transport", "交通", .expense, "car", "blue", ["公共交通", "打车", "加油", "停车", "火车机票"])
        addPrimary("expense.shopping", "购物", .expense, "bag", "amber", ["日用品", "服饰鞋包", "数码电器", "家居用品", "其他购物"])
        addPrimary("expense.home", "住房", .expense, "house", "green", ["房租", "房贷", "物业", "水电燃气", "维修"])
        addPrimary("expense.fun", "娱乐", .expense, "ticket", "blue", ["电影演出", "游戏", "旅行", "运动健身", "订阅会员"])
        addPrimary("expense.health", "医疗", .expense, "cross.case", "coral", ["药品", "门诊", "体检", "保险", "护理"])
        addPrimary("expense.study", "学习", .expense, "book", "amber", ["书籍", "课程", "考试", "文具", "知识付费"])
        addPrimary("expense.gift", "人情", .expense, "gift", "green", ["礼物", "红包", "请客", "家庭支出", "捐赠"])
        addPrimary("expense.other", "其他", .expense, "ellipsis.circle", "blue", ["手续费", "罚款", "未知支出", "其他"])

        addPrimary("income.salary", "工资", .income, "banknote", "green", ["基本工资", "绩效奖金", "补贴", "加班费"])
        addPrimary("income.bonus", "奖金", .income, "star", "amber", ["年终奖", "项目奖金", "节日奖金", "其他奖金"])
        addPrimary("income.side", "副业", .income, "briefcase", "blue", ["咨询", "兼职", "内容收入", "服务收入"])
        addPrimary("income.invest", "投资", .income, "chart.line.uptrend.xyaxis", "green", ["股票基金", "利息", "分红", "理财收益"])
        addPrimary("income.reimburse", "报销", .income, "doc.text", "blue", ["公司报销", "差旅报销", "医保报销", "退款"])
        addPrimary("income.other", "其他", .income, "plus.circle", "amber", ["红包", "礼金", "二手出售", "其他收入"])

        return categories
    }()
}

extension Double {
    var currencyText: String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencySymbol = "¥"
        formatter.maximumFractionDigits = truncatingRemainder(dividingBy: 1) == 0 ? 0 : 2
        return formatter.string(from: NSNumber(value: self)) ?? "¥0"
    }
}

extension Date {
    var shortDateText: String {
        let formatter = DateFormatter()
        formatter.dateFormat = "M月d日"
        return formatter.string(from: self)
    }
}

extension Color {
    static let ssjBackground = Color(red: 0.965, green: 0.976, blue: 0.972)
    static let ssjGreen = Color(red: 0.05, green: 0.58, blue: 0.38)
    static let ssjCoral = Color(red: 0.93, green: 0.32, blue: 0.27)
}
