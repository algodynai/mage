/**
 * A stored message with all 16 components of the first catalog. Chats keep such messages, so a later change of the
 * catalog must not change this text or the drawing that `MessageBody.test.tsx` expects from it.
 */
export const allComponentsMessage = `Here is the garden plan.

\`\`\`openui-lang
root = Stack([title, intro, badge, rule, grid, panel, table, compare, chart, meter, steps, more], "column", "m")
title = Heading("Spring beds", 1)
intro = Text("Sow **kale** first with \`rows\` apart.", "muted", "s")
badge = Badge("On track", "success")
rule = Divider()
grid = Grid([trays, tips], [1, 2], "s")
trays = Stat("Trays", 12, "of 20 ordered", "accent")
tips = List(["Water early", "**Shade** at noon"], "number")
panel = Panel([snippet], "Planting script", "sunken")
snippet = Code("sow --crop kale", "sh")
table = Table(["Crop", "Days"], [["Kale", 55], ["Leek", 120]], 0)
compare = Compare([{name: "Raised bed", note: "Warm", pick: true}, {name: "Ground"}], [{point: "Drainage", values: ["good: fast", "bad: slow"]}])
chart = BarChart(["Kale", "Leek"], [55, [90, 120]], "days", 0, 100)
meter = Meter("Compost", 30, 50, "kg", "warning")
steps = Timeline([{title: "Order seeds", time: "Mon", detail: "From the co-op", state: "done"}, {title: "Sow", state: "current"}, {title: "Thin", state: "next"}, {title: "Net", state: "failed"}])
more = Details([why], "Why these crops")
why = Text("Both take frost.")
\`\`\`

Tell me if the order is wrong.`;
