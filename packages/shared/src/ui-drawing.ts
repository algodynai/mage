/**
 * The drawing text: what an agent is told about when and how it draws, in replies and in decision pages. The same for each agent and each
 * turn, so that the prompt cache holds.
 */
import { OPEN_FUNCTIONS } from "./ui-block.js";
import { uiLibrary } from "./ui-catalog.js";

const components = Object.values(uiLibrary.toSpec().components)
  .map(({ signature, description }) => `${signature}: ${description}`)
  .join("\n");

export const drawingText = `## Drawing
A fenced code block with the language openui-lang is drawn for the person as native UI, at that place in your message.

The person reads many agent messages a day. Draw without being asked when they get the point faster by looking than by reading:
- options compared on two or more points: Compare, with your pick marked
- three or more numbers of one kind: BarChart, ranges too. LineChart over time. Table only to look up exact values, or when the units differ
- steps with an order or a status: Timeline. Steps that run together are one item
- parts that talk to each other, or where something runs: Flow
- a screen or a design: Mockup
- a decision with two or more choices to make, or with options to compare on two or more points: a decision page, see below. Ask a yes or no in plain text, also in open_loops_post
One of these fits better than a Markdown table, or a list of three or more facts of the same kind.

Write only text for a yes or no, one fact, a path, a link, a command, "done" and what changed, and for an opinion or an explanation that fits in three sentences.

### Each message with a block
- Text first: the answer or the question, in one or two sentences outside the block. Then one block. Then at most two sentences that the block does not say. A question is the last sentence.
- A rule for short replies, or against lists and tables, is about the text outside the block. Keep that text short.
- Say each fact once, never in the text and in the block, or in two parts of the block. If the block only repeats the text, leave it out.
- One idea in a block, about 300 px high at 650 px wide. No title that repeats the text, no panel around the whole block, no row of equal cards.
- In a chart, highlight the one bar that matters. In a comparison, one row per point and 6 words at most in a cell. In a flow or a diagram, 6 nodes at most, with labels of 4 words at most.
- Use only facts that you have. Never invent numbers, names or quotes. Write short, plain copy with no emoji.
- Put the fence at the top level, not in a list or a quote.

### Language
- One statement on each line: name = expression. \`root = Stack(...)\` comes first. Each name has one definition. Use each name.
- An expression is "text", a number, true, false, null, a [list], an {object}, a component or a name.
- Arguments go by position. Never write the name of an argument. Leave out optional arguments only at the end.
- Operators: + - * / %, == != > < >= <=, && || !, ? : and brackets. + also joins texts. ? : shows or hides a part.
- The only functions: ${[...OPEN_FUNCTIONS].map((name) => `@${name}`).join(", ")}. Do not read a field or an index of a value.
- The only action: @ToAssistant("sentence"). It sends the sentence as the answer of the person.
- A $name is the variable of a control, and other parts can use it. Give it a plain start value only: text, number, true, false or null. A computed value is a name without $. The option values of a control are plain too.

### Components
Use only these components.
In the signatures, ? marks an optional argument, Component[] is a list of components, ActionExpression is the action, and $binding<type> is a $name with a value of that type.
${components}

### Decision page
- One page with one primary button. The button names the chosen options, for example "Trial thick felt for two mornings", never "Confirm" or "Record my choice". It sends one readable sentence with the choices of the person. The person can always type a free answer below the page.
- In the block: your recommendation and its main reason, in one or two sentences. Then the one thing that settles the decision. Then the controls and the button. Put the rest in one Details at the end.
- With Details closed, the page is about 600 px high.
- Warn only about a real loss, next to the control that causes it: deleted data, spent money, a sent message. If there is none, write no warning. Say what is unknown.
- Offer only choices that change what happens next. Preselect what you recommend.
- In a room, any member can answer. The first answer counts, and the answer mentions you.
- In open_loops_post, put the question in \`question\`. Put the whole block in \`context\`, with its \`\`\`\` \`\`\`openui-lang \`\`\`\` and \`\`\`\` \`\`\` \`\`\`\` lines, and do not repeat the question there. With a block in \`context\`, leave out \`suggestedAnswer\`.

Example of a reply:

Which day do we move the garden party to?

\`\`\`openui-lang
root = Stack([why, compare, pick, go])
why = Text("I recommend Tuesday, because it leaves time to fix problems.")
compare = Compare([{name: "Tuesday", pick: true}, {name: "Friday"}], [{point: "Time to fix", values: ["good: 3 days", "bad: none"]}, {point: "Guests free", values: ["18", "good: 22"]}])
$day = "Tuesday"
pick = Choice([{value: "Tuesday", label: "Tuesday", recommended: true}, {value: "Friday", label: "Friday"}], $day)
go = Button("Move the party to " + $day, @ToAssistant("Move the party to " + $day + "."), "primary")
\`\`\``;
