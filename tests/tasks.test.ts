import { describe, expect, it } from "vitest";
import { createTask } from "../src/tasks.js";

describe("createTask", () => {
  it("creates a pending task", () => {
    const task = createTask("Review dependencies", "Check outdated packages.");

    expect(task.title).toBe("Review dependencies");
    expect(task.description).toBe("Check outdated packages.");
    expect(task.status).toBe("pending");
    expect(task.id).toBeTruthy();
    expect(Number.isNaN(Date.parse(task.createdAt))).toBe(false);
  });

  it("trims title and description", () => {
    const task = createTask("  Update README  ", "  Add examples.  ");

    expect(task.title).toBe("Update README");
    expect(task.description).toBe("Add examples.");
  });

  it("rejects an empty title", () => {
    expect(() => createTask("   ", "Description")).toThrow(
      "Task title is required.",
    );
  });

  it("rejects an empty description", () => {
    expect(() => createTask("Title", "   ")).toThrow(
      "Task description is required.",
    );
  });
});
