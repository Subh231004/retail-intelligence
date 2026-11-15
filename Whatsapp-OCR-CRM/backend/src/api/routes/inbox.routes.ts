import { Router } from "express";
import { listConversations, getConversation, sendConversationMessage } from "../controllers/inbox.controller";
import { tenantAuth } from "../middlewares/tenant-auth";

const router = Router();

router.get("/", ...tenantAuth, listConversations);
router.get("/:conversationId", ...tenantAuth, getConversation);
router.post("/:conversationId/messages", ...tenantAuth, sendConversationMessage);

export default router;
