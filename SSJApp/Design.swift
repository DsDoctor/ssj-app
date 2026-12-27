import SwiftUI

extension Color {
    init(hex: Int) {
        self.init(.sRGB, red: Double((hex >> 16) & 255) / 255,
                  green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255)
    }
    static let palace = Color(hex: 0x073D42)
    static let gold = Color(hex: 0xE9C280)
    static let ivory = Color(hex: 0xFCF6EE)
    static let ink = Color(hex: 0x162E30)
    static let tile = Color(hex: 0x5E706F)
    static let jade = Color(hex: 0x087E60)
    static let rule = Color(hex: 0xE5EBE9)
}

extension Font {
    static func heading(_ size: CGFloat) -> Font { .custom("LedgerNotoSerifSC", size: size, relativeTo: .headline) }
    static func figure(_ size: CGFloat) -> Font { .custom("LedgerInter", size: size, relativeTo: .body).monospacedDigit() }
}

extension View {
    func card(padding: CGFloat = 16) -> some View {
        self.padding(padding).background(.white, in: RoundedRectangle(cornerRadius: 16))
    }

    func errorAlert(_ message: Binding<String?>) -> some View {
        alert("未能保存", isPresented: Binding(get: { message.wrappedValue != nil },
                                                set: { if !$0 { message.wrappedValue = nil } })) {
            Button("知道了", role: .cancel) {}
        } message: { Text(message.wrappedValue ?? "") }
    }
}

// Keep the pressed state separate from data updates. Saving and navigation never wait on animations.
struct LedgerPress: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduced
    var scale: CGFloat = 0.97

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.72 : 1)
            .scaleEffect(configuration.isPressed && !reduced ? scale : 1)
            .animation(reduced ? nil : .smooth(duration: configuration.isPressed ? 0.09 : 0.16),
                       value: configuration.isPressed)
    }
}

private struct LedgerChange<Value: Equatable>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduced
    let value: Value

    func body(content: Content) -> some View {
        content.animation(reduced ? nil : .smooth(duration: 0.19), value: value)
    }
}

private struct LedgerSwap<Key: Hashable>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduced
    let key: Key
    let offset: CGFloat

    func body(content: Content) -> some View {
        ZStack(alignment: .topLeading) {
            content.id(key)
                .transition(reduced ? .identity : .asymmetric(
                    insertion: .offset(x: offset).combined(with: .opacity),
                    removal: .opacity
                ))
        }
        .animation(reduced ? nil : .easeOut(duration: 0.23), value: key)
    }
}

private struct LedgerSheet: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var presented = false

    func body(content: Content) -> some View {
        content
            .opacity(reduced || presented ? 1 : 0.84)
            .offset(y: reduced || presented ? 0 : 9)
            .animation(reduced ? nil : .easeOut(duration: 0.21), value: presented)
            .onAppear { presented = true }
    }
}

extension View {
    func ledgerChange<Value: Equatable>(_ value: Value) -> some View {
        modifier(LedgerChange(value: value))
    }

    func ledgerSwap<Key: Hashable>(_ key: Key, offset: CGFloat = 14) -> some View {
        modifier(LedgerSwap(key: key, offset: offset))
    }

    func ledgerSheet() -> some View {
        modifier(LedgerSheet())
    }
}

struct SaveButton: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title).font(.headline).frame(maxWidth: .infinity, minHeight: 50)
                .foregroundStyle(.white).background(Color.palace, in: Capsule())
        }.buttonStyle(LedgerPress())
    }
}

struct BalanceCard: View {
    let title: String
    let entries: [Transaction]
    var compact = false
    @Binding var hidden: Bool
    let choose: () -> Void
    let shift: (Int) -> Void

    var body: some View {
        let totals = Totals(entries)
        VStack(alignment: .leading, spacing: compact ? 6 : 11) {
            HStack(spacing: 0) {
                Button(action: choose) {
                    Text(title + "结余").font(.heading(17)).frame(minHeight: 38)
                }
                .accessibilityHint("选择记账时段")
                Button { hidden.toggle() } label: {
                    Image(systemName: hidden ? "eye.slash" : "eye")
                        .font(.system(size: 16, weight: .medium)).frame(width: 40, height: 38)
                        .contentTransition(.opacity).ledgerChange(hidden)
                }.accessibilityLabel(hidden ? "显示金额" : "隐藏金额")
            }
            Button(action: choose) {
                Text(Money.text(totals.balance, concealed: hidden))
                    .font(.figure(compact ? 33 : 40)).foregroundStyle(Color.gold)
                    .contentTransition(.numericText(value: Double(totals.balance))).ledgerChange(totals.balance)
                    .lineLimit(1).minimumScaleFactor(0.54)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }.accessibilityHint("选择记账时段")
            HStack(spacing: 0) {
                number((title.hasSuffix("年") ? "年" : "月") + "收入", value: totals.income)
                    .padding(.trailing, 8)
                Rectangle().fill(Color.gold).frame(width: 1, height: 33)
                number((title.hasSuffix("年") ? "年" : "月") + "支出", value: totals.expense)
                    .padding(.leading, 21)
            }.padding(.top, compact ? 2 : 8)
        }
        .buttonStyle(LedgerPress(scale: 0.985))
        .foregroundStyle(Color.ivory)
        .padding(.top, compact ? 9 : 11)
        .padding(.horizontal, 22)
        .padding(.bottom, compact ? 14 : 18)
        .background(Color.palace, in: RoundedRectangle(cornerRadius: 20))
        .padding(.horizontal, 8)
        .simultaneousGesture(DragGesture(minimumDistance: 30).onEnded { value in
            guard abs(value.translation.width) > 1.5 * abs(value.translation.height) else { return }
            shift(value.translation.width < 0 ? 1 : -1)
        })
    }

    private func number(_ label: String, value: Int64) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label).font(.heading(15))
            Text(Money.text(value, concealed: hidden)).font(.figure(20))
                .contentTransition(.numericText(value: Double(value))).ledgerChange(value)
                .lineLimit(1).minimumScaleFactor(0.5)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct Badge: View {
    let icon: String
    var size: CGFloat = 41

    var body: some View {
        Image(systemName: icon == "car.fill" ? "car" : icon)
            .symbolRenderingMode(.monochrome)
            .font(.system(size: size * 0.49, weight: .regular)).foregroundStyle(Color.palace)
            .frame(width: size, height: size)
            .background(Color.palace.opacity(0.045), in: Circle())
            .accessibilityHidden(true)
    }
}

struct EntryList: View {
    let entries: [Transaction]
    let hidden: Bool
    let empty: String
    let select: (Transaction) -> Void
    @Environment(LedgerStore.self) private var store

    var body: some View {
        let groups = Dictionary(grouping: entries, by: \.day)
        let days = groups.keys.sorted(by: >)
        let categories = store.journal.categoryIndex
        LazyVStack(alignment: .leading, spacing: 0) {
            if days.isEmpty {
                VStack(spacing: 13) {
                    Image(systemName: "list.bullet.rectangle").font(.title).foregroundStyle(Color.palace)
                    Text(empty).font(.subheadline).foregroundStyle(Color.tile).multilineTextAlignment(.center)
                }.frame(maxWidth: .infinity).padding(.vertical, 66)
            }
            ForEach(days, id: \.self) { day in
                let items = groups[day] ?? []
                dayTitle(day)
                ForEach(items) { entry in
                    if let category = categories[entry.category] {
                        let child = entry.subcategory.flatMap { categories[$0] }
                        let detail = [child?.name ?? "", child?.name == entry.note ? "" : entry.note]
                            .filter { !$0.isEmpty }.joined(separator: " · ")
                        Button { select(entry) } label: {
                            HStack(spacing: 14) {
                                Badge(icon: category.icon)
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(category.name).font(.system(.body, weight: .semibold)).foregroundStyle(Color.ink)
                                    if !detail.isEmpty {
                                        Text(detail).font(.subheadline).foregroundStyle(Color.tile)
                                    }
                                }.lineLimit(1)
                                Spacer(minLength: 0)
                                Text(Money.text(entry.signed, signed: true, concealed: hidden))
                                    .font(.figure(17)).lineLimit(1).minimumScaleFactor(0.58)
                                    .foregroundStyle(entry.flow == .income ? Color.jade : Color.ink)
                                    .layoutPriority(1)
                            }.frame(minHeight: 62).contentShape(Rectangle())
                        }
                        .buttonStyle(LedgerPress(scale: 0.985))
                    }
                    if entry.id != items.last?.id { Divider().padding(.leading, 55) }
                }
                if day != days.last {
                    Divider().padding(.top, 1)
                }
            }
        }
        .ledgerChange(entries.map(\.id))
        .padding(.horizontal, 20).padding(.bottom, 14)
        .background(.white, in: RoundedRectangle(cornerRadius: 16))
    }

    private func dayTitle(_ day: Int) -> some View {
        let date = JournalDate.date(day)
        let calendar = JournalDate.calendar
        let prefix = calendar.isDateInToday(date) ? "今天" : calendar.isDateInYesterday(date) ? "昨天" : ""
        let weekday = ["日","一","二","三","四","五","六"][calendar.component(.weekday, from: date) - 1]
        return HStack(spacing: 6) {
            if !prefix.isEmpty {
                Text(prefix).font(.system(.body, weight: .semibold)).foregroundStyle(Color.palace)
            }
            Text("\(day / 100 % 100)月\(day % 100)日（周\(weekday)）")
                .font(.system(.callout, weight: .medium)).foregroundStyle(Color.tile)
        }
        .padding(.top, 14).padding(.bottom, 5)
    }
}
