import express, { type Request, type Response } from "express";
import { createTask, type MaintenanceTask } from "./tasks.js";

export const app = express();
export const tasks: MaintenanceTask[] = [];

app.disable("x-powered-by");
app.use(express.json());

app.get("/health", (_request: Request, response: Response) => {
  response.json({ status: "ok" });
});

app.get("/tasks", (_request: Request, response: Response) => {
  response.json({ tasks, total: tasks.length });
});

app.post("/tasks", (request: Request, response: Response) => {
  try {
    const { title, description } = request.body as {
      title?: string;
      description?: string;
    };

    const task = createTask(title ?? "", description ?? "");
    tasks.push(task);

    response.status(201).json({ task });
  } catch (error) {
    response.status(400).json({
      error: error instanceof Error ? error.message : "Invalid task.",
    });
  }
});
