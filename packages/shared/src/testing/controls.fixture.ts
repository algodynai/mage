/**
 * A stored message with the six controls. Chats keep such messages, so a later change of the catalog must not change
 * this text, the drawing that `MessageBody.test.tsx` expects from it or its plain text.
 */
export const controlsMessage = `Here is the watering plan.

\`\`\`openui-lang
root = Stack([view, crop, language, rain, cap, note, total, state, extra])
$view = "beds"
$crop = "kale"
$rain = true
$cap = 60
$note = "North side first"
view = Tabs([{value: "beds", label: "Raised beds"}, {value: "pots", label: "Pots"}], $view)
crop = Choice([{value: "kale", label: "Kale", description: "Hardy in frost.", recommended: true}, {value: "leek", label: "Leek"}], $crop)
language = Select("Label language", [{value: "en", label: "English"}, {value: "fr", label: "French"}], $language)
rain = Toggle("Count the rain", $rain)
cap = Slider("Weekly cap", 20, 100, $cap, 5, "$")
note = Input("Note", $note, "For the helper")
used = $rain ? @Round($cap * 0.5) : $cap
total = BarChart(["Used", "Cap"], [used, $cap], "$")
state = Text($rain && used < 50 ? "Well below the cap." : "Rain counts: " + ($rain ? "yes" : "no"))
extra = $view == "beds" ? Text("Beds get water at dawn.") : Text("Pots get water at dusk.")
\`\`\`

Tell me if the cap is wrong.`;
