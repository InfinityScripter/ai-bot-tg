/** Process-wide samples, including native buffers. No article or user data. */
export function logMemory(stage: string, counts: Record<string, number>) {
  console.log("[memory]", JSON.stringify({ stage, ...counts, ...process.memoryUsage() }));
}
