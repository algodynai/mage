---
script: webhooks/linear-bug-filter.mjs
---
A Linear issue with the label Bug needs work. The script result gives its number and title on the first line, and its URL on the second line.

1. Look at the task list. If a task has this issue number, do nothing more for it.
2. Add one task with the issue number in its title.
3. Start one worker for the task and link its run to the task.
4. Say in the chat what you started.
