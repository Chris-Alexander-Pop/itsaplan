ALTER TABLE "agent_chat_message" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "agent_run" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "ai_agent" ADD COLUMN "harness_models" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "delegate_model" text;