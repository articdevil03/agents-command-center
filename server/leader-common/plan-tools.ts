// Shared with Claude's saved Plan hold. Adapter cards normalize writes to these names.
export const planRefusesTool = (tool: string): boolean => ["Edit", "MultiEdit", "Write", "NotebookEdit", "Bash", "PowerShell"].some((name) => name.toLowerCase() === tool.toLowerCase());
