import bank from "../problems.json" with { type: "json" };

export const problems = new Map(bank.map(p => [p.id, p]));

export function publicProblem(problem) {
  const { id, title, difficulty, roundType, tags, promptMarkdown, constraints, starterCode } = problem;
  return { id, title, difficulty, roundType, tags, promptMarkdown, constraints, starterCode,
    testCases: problem.testCases.map(({ id, isHidden, input, expectedOutput }) =>
      isHidden ? { id, isHidden } : { id, isHidden, input, expectedOutput }),
  };
}

export const normalize = value => value.trim().split("\n").map(line => line.trim()).join("\n");
