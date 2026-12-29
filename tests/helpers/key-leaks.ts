export function runsOfFourFound(secret: string, text: string): string[] {
  const runs = secret
    .split(/\s+/)
    .flatMap((part) =>
      Array.from({ length: Math.max(part.length - 3, 0) }, (_, at) => part.slice(at, at + 4)),
    );
  return runs.filter((run) => text.includes(run));
}
