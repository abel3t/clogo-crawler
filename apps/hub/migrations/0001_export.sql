ALTER TABLE `CrawlItems` ADD `changedAt` text;--> statement-breakpoint
ALTER TABLE `CrawlItems` ADD `takenVersion` text;--> statement-breakpoint
CREATE INDEX `CrawlItems_changedAt_idx` ON `CrawlItems` (`changedAt`,`region`,`marketplace`,`itemId`) WHERE changedAt IS NOT NULL;