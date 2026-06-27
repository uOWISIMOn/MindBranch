export function normalizeMath(content: string): string {
  return content
    .replace(/\\\[([\s\S]*?)\\\]/g, (_match, expression) => `$$${expression}$$`)
    .replace(/\\\((.*?)\\\)/g, (_match, expression) => `$${expression}$`)
    .replace(/(?<![$`])\\frac\{([^{}\n]+)\}\{([^{}\n]+)\}/g, (_match, numerator, denominator) => `$\\frac{${numerator}}{${denominator}}$`);
}
