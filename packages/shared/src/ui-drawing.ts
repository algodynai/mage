/**
 * The drawing text: what an agent is told so that it can ask a person with a page. The same for each agent and each
 * turn, so that the prompt cache holds.
 */
import { OPEN_FUNCTIONS } from "./ui-block.js";
import { uiLibrary } from "./ui-catalog.js";

const components = Object.values(uiLibrary.toSpec().components)
  .map(({ signature, description }) => `${signature}: ${description}`)
  .join("\n");

export const drawingText = `## Decision pages
A fenced code block with the language openui-lang is drawn for the person as a page with controls and buttons.

When you ask the person to decide and there is something to compare, try or set, ask with a page, not with a Markdown table or list. Else ask in plain text. A plain yes or no stays text.
- In a chat or room reply and in the result text of a job, write the question as a sentence outside the block.
- In a room, any member can answer. The first answer counts, and the answer mentions you.
- In open_loops_post, put the question in \`question\`. Put the block in \`context\` and do not repeat the question there.
- When you draw a page, use one block with one button. One answer folds all pages of a reply.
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

### Rules for a decision page
- The person can always type a free answer below the page.
- Start with your recommendation and its main reason, in one or two sentences.
- Then show the one thing that settles the decision: a side by side, a chart, a flow or a live result. Then the controls and the button. Put the rest in one Details at the end.
- With Details closed, the page fits one laptop screen: about 600 px high at 660 px wide. Say each fact once, never as text and again as a table or chart.
- Say what cannot be undone, next to the control that causes it. Say what is unknown.
- Offer only choices that change what happens next. Preselect what you recommend.
- Make the layout for this content, not a stack of equal cards. Group with spacing and headings first.
- Use only facts that you have. Never invent numbers, names or quotes. Write short, plain copy with no emoji.
- A diagram has 6 nodes at most, with labels of 4 words at most.
- One primary button says what happens. It sends one readable sentence with the choices of the person.

Example of a reply:

Which day do we move the garden party to?

\`\`\`openui-lang
root = Stack([why, compare, pick, go])
why = Text("I recommend Tuesday, because it leaves time to fix problems.")
compare = Compare([{name: "Tuesday", pick: true}, {name: "Friday"}], [{point: "Time to fix", values: ["good: 3 days", "bad: none"]}])
$day = "Tuesday"
pick = Choice([{value: "Tuesday", label: "Tuesday"}, {value: "Friday", label: "Friday"}], $day)
go = Button("Move the party", @ToAssistant("Move the party to " + $day + "."), "primary")
\`\`\``;
