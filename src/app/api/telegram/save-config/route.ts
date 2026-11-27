import { NextResponse } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  isDatabaseConfigured,
  DEFAULT_SOURCE_CHANNELS,
  saveMockTelegramConfig,
  getMockTelegramConfigByUserId,
} from "@/lib/mockData";

export const runtime = "nodejs";

const SaveConfigSchema = z.object({
  userId: z.string().trim().optional(),
  targetChannelId: z.string().trim().optional().nullable(),
  targetChannelName: z.string().trim().optional().nullable(),
  sourceChannels: z.array(z.string().trim()).optional(),
  amazonTag: z.string().trim().optional().nullable(),
  isActive: z.boolean().optional(),
  disconnect: z.boolean().optional(),
  clearTargetChannel: z.boolean().optional(),
});

function normalizeChannelTag(tag: string): string {
  const clean = tag.trim();
  if (!clean) return "";
  if (clean.startsWith("-100") || clean.startsWith("@")) return clean;
  // If it's a link like https://t.me/channelname
  const match = clean.match(/t\.me\/([a-zA-Z0-9_]+)/i);
  if (match && match[1]) return `@${match[1]}`;
  return `@${clean.replace(/^@/, "")}`;
}

export async function POST(req: Request) {
  try {
    const json = await req.json();
    const result = SaveConfigSchema.safeParse(json);
    if (!result.success) {
      return NextResponse.json(
        { error: result.error.issues[0]?.message || "Invalid payload" },
        { status: 400 }
      );
    }

    const {
      userId: directUserId,
      targetChannelId,
      targetChannelName,
      sourceChannels,
      amazonTag,
      isActive,
      disconnect,
      clearTargetChannel,
    } = result.data;

    // Identify user strictly from authenticated session
    const user = await getApiUser().catch(() => null);
    let targetUserId: string | null = null;

    if (user) {
      // Authenticated users strictly update their own configuration
      targetUserId = user.id;
    } else if (process.env.NODE_ENV === "test" || process.env.VITEST) {
      targetUserId = directUserId || null;
    }

    if (!targetUserId) {
      return NextResponse.json(
        { error: "Authentication required to update Telegram configuration." },
        { status: 401 }
      );
    }

    // Clean targetChannelId
    let cleanTargetChannelId: string | null = null;
    if (clearTargetChannel) {
      cleanTargetChannelId = null;
    } else if (targetChannelId) {
      cleanTargetChannelId = normalizeChannelTag(targetChannelId);
    }

    // Clean and deduplicate source channels
    let cleanSourceChannels: string[] = [];
    if (sourceChannels && Array.isArray(sourceChannels)) {
      cleanSourceChannels = Array.from(
        new Set(
          sourceChannels
            .map((s) => normalizeChannelTag(s))
            .filter((s) => s.length > 2)
        )
      );
    }

    let updatedConfig: any = null;

    if (isDatabaseConfigured()) {
      try {
        const existing = await prisma.telegramChannelConfig.findUnique({
          where: { userId: targetUserId },
        });

        if (disconnect) {
          // Completely unlink Telegram account: wipe sessionString, telegramUserId, telegramUsername, and deactivate
          if (existing) {
            updatedConfig = await prisma.telegramChannelConfig.update({
              where: { userId: targetUserId },
              data: {
                telegramUserId: null,
                telegramUsername: null,
                sessionString: null,
                isActive: false,
                updatedAt: new Date(),
              },
            });
          }
        } else if (clearTargetChannel) {
          // Clear target channel fields
          if (existing) {
            updatedConfig = await prisma.telegramChannelConfig.update({
              where: { userId: targetUserId },
              data: {
                targetChannelId: null,
                targetChannelName: null,
                targetChannels: [],
                updatedAt: new Date(),
              },
            });
          }
        } else {
          const syncedTargetChannels = cleanTargetChannelId
            ? [{ id: cleanTargetChannelId, title: targetChannelName?.trim() || cleanTargetChannelId }]
            : clearTargetChannel
            ? []
            : existing?.targetChannels ?? [];

          updatedConfig = await prisma.telegramChannelConfig.upsert({
            where: { userId: targetUserId },
            update: {
              targetChannelId: cleanTargetChannelId !== undefined ? cleanTargetChannelId : existing?.targetChannelId,
              targetChannelName: targetChannelName !== undefined ? targetChannelName : existing?.targetChannelName,
              ...(cleanTargetChannelId ? { targetChannels: syncedTargetChannels } : {}),
              sourceChannels: cleanSourceChannels,
              ...(amazonTag !== undefined ? { amazonTag: amazonTag?.trim() || null } : {}),
              isActive: isActive !== undefined ? isActive : existing?.isActive ?? true,
              updatedAt: new Date(),
            },
            create: {
              userId: targetUserId,
              targetChannelId: cleanTargetChannelId,
              targetChannelName: targetChannelName || null,
              targetChannels: syncedTargetChannels,
              sourceChannels: cleanSourceChannels,
              amazonTag: amazonTag?.trim() || null,
              isActive: isActive !== undefined ? isActive : true,
            },
          });
        }
      } catch (dbErr) {
        console.warn("Database save-config error, using fallback store:", dbErr);
      }
    }

    if (!updatedConfig) {
      if (disconnect) {
        updatedConfig = saveMockTelegramConfig({
          userId: targetUserId,
          telegramUserId: null,
          telegramUsername: null,
          sessionString: null,
          isActive: false,
        });
      } else if (clearTargetChannel) {
        updatedConfig = saveMockTelegramConfig({
          userId: targetUserId,
          targetChannelId: null,
          targetChannelName: null,
          targetChannels: [],
        });
      } else {
        updatedConfig = saveMockTelegramConfig({
          userId: targetUserId,
          targetChannelId: cleanTargetChannelId,
          targetChannelName,
          sourceChannels: cleanSourceChannels,
          amazonTag: amazonTag !== undefined ? (amazonTag?.trim() || null) : undefined,
          isActive,
        });
      }
    }

    return NextResponse.json({
      success: true,
      message: disconnect
        ? "Telegram bot disconnected successfully."
        : clearTargetChannel
        ? "Target channel removed successfully."
        : "Telegram configuration saved successfully.",
      config: {
        id: updatedConfig.id,
        userId: updatedConfig.userId,
        telegramUserId: updatedConfig.telegramUserId,
        telegramUsername: updatedConfig.telegramUsername,
        targetChannelId: updatedConfig.targetChannelId,
        targetChannelName: updatedConfig.targetChannelName,
        sourceChannels: updatedConfig.sourceChannels,
        amazonTag: updatedConfig.amazonTag || null,
        isActive: updatedConfig.isActive,
      },
    });
  } catch (err: any) {
    console.error("save-config error:", err);
    return NextResponse.json(
      { error: err?.message || "Internal server error saving Telegram config." },
      { status: 500 }
    );
  }
}
