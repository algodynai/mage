/**
 * A stored message with buttons. Chats keep such messages, so a later change of the catalog must not change this text,
 * the drawing that `MessageBody.test.tsx` expects from it or its plain text.
 */
export const buttonMessage = `Here is the order.

\`\`\`openui-lang
root = Stack([trays, send, wait, later])
$count = 3
trays = Slider("Trays", 1, 9, $count)
send = Button("Order the seeds", order)
order = @ToAssistant("Order " + $count + " trays of kale.", "hidden note")
wait = Button("Wait a week", $count > 5 ? @ToAssistant("Wait, that is a lot.") : @ToAssistant("Wait a week."), "secondary")
later = Button("Not now")
\`\`\`

Press one when you are ready.`;
