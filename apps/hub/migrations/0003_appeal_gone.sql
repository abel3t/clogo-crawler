-- appealScore and appealDetail stay in the table, unread: the 124 scores the AI gave are kept for comparing with a
-- person's own scores, should anyone want to.
-- The appeal step is gone (protocol 2): what waited for it, or was being judged, goes straight to the drawing.
UPDATE `CrawlItems` SET `step` = 'render', `status` = CASE WHEN `status` = 'leased' THEN 'ready' ELSE `status` END, `agentId` = NULL, `leaseToken` = NULL, `leaseUntil` = NULL WHERE `step` = 'appeal';--> statement-breakpoint
-- Products turned down only for a watermark the appeal step saw: drawn like any other now, from their cutouts again
-- (a turned-down product keeps its page, not its cutouts).
UPDATE `CrawlItems` SET `itemState` = 'candidate', `step` = 'images', `status` = 'ready', `nextDueAt` = NULL, `rejectReason` = NULL, `rejections` = 0 WHERE `itemState` = 'rejected' AND `rejectReason` = 'appeal:watermark' AND `files` LIKE '%page.json%';--> statement-breakpoint
-- Search no longer keeps the products it turns down on their card (flow.ts foundBySearch): those it kept go, unless a
-- page was crawled for them since (files).
DELETE FROM `CrawlItems` WHERE `itemState` = 'rejected' AND `rejectReason` LIKE 'search:%' AND `files` IS NULL AND `status` = 'idle';
