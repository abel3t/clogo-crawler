CREATE TABLE `Agents` (
	`agentId` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`tokenHash` text NOT NULL,
	`kinds` text DEFAULT '[]' NOT NULL,
	`network` text,
	`version` text,
	`isActive` integer DEFAULT true NOT NULL,
	`createdAt` text NOT NULL,
	`lastSeenAt` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `Agents_tokenHash_unique` ON `Agents` (`tokenHash`);--> statement-breakpoint
CREATE TABLE `Checkpoints` (
	`name` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updatedAt` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `CrawlItems` (
	`region` text NOT NULL,
	`marketplace` text NOT NULL,
	`itemId` text NOT NULL,
	`url` text NOT NULL,
	`itemState` text NOT NULL,
	`rejectReason` text,
	`rejections` integer DEFAULT 0 NOT NULL,
	`removedChecks` integer DEFAULT 0 NOT NULL,
	`keyword` text,
	`facts` text,
	`dataHash` text,
	`imageHash` text,
	`appealScore` real,
	`appealDetail` text,
	`commissionRate` real,
	`files` text,
	`step` text NOT NULL,
	`status` text NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`notBefore` text NOT NULL,
	`nextDueAt` text,
	`agentId` text,
	`leaseToken` text,
	`leaseUntil` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`lastError` text,
	`updatedAt` text NOT NULL,
	`firstSeenAt` text NOT NULL,
	PRIMARY KEY(`region`, `marketplace`, `itemId`)
);
--> statement-breakpoint
CREATE INDEX `CrawlItems_step_priority_notBefore_idx` ON `CrawlItems` (`step`,priority DESC,`notBefore`) WHERE status IN ('ready', 'leased');--> statement-breakpoint
CREATE INDEX `CrawlItems_nextDueAt_idx` ON `CrawlItems` (`nextDueAt`) WHERE status = 'idle';--> statement-breakpoint
CREATE TABLE `Keywords` (
	`region` text NOT NULL,
	`marketplace` text NOT NULL,
	`keyword` text NOT NULL,
	`keywordGroup` text NOT NULL,
	`step` text NOT NULL,
	`status` text NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`notBefore` text NOT NULL,
	`nextDueAt` text,
	`agentId` text,
	`leaseToken` text,
	`leaseUntil` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`lastError` text,
	`updatedAt` text NOT NULL,
	`createdAt` text NOT NULL,
	PRIMARY KEY(`region`, `marketplace`, `keyword`)
);
--> statement-breakpoint
CREATE INDEX `Keywords_step_priority_notBefore_idx` ON `Keywords` (`step`,priority DESC,`notBefore`) WHERE status IN ('ready', 'leased');--> statement-breakpoint
CREATE INDEX `Keywords_nextDueAt_idx` ON `Keywords` (`nextDueAt`) WHERE status = 'idle';--> statement-breakpoint
CREATE TABLE `Usage` (
	`day` text PRIMARY KEY NOT NULL,
	`rowsRead` integer NOT NULL,
	`rowsWritten` integer NOT NULL,
	`checkedAt` text NOT NULL
);
