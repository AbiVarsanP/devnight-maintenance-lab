export type TaskStatus = "pending" | "in_progress" | "completed";

export interface MaintenanceTask {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  createdAt: string;
}

export function createTask(
  title: string,
  description: string,
): MaintenanceTask {
  const normalizedTitle = title.trim();
  const normalizedDescription = description.trim();

  if (!normalizedTitle) {
    throw new Error("Task title is required.");
  }

  if (!normalizedDescription) {
    throw new Error("Task description is required.");
  }

  return {
    id: crypto.randomUUID(),
    title: normalizedTitle,
    description: normalizedDescription,
    status: "pending",
    createdAt: new Date().toISOString(),
  };
}
