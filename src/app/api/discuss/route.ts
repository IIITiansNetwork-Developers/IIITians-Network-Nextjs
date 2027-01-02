import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/lib/mongoose";
import Discuss from "@/models/Discuss";
import DiscussAccount from "@/models/DiscussAccount";
import jwt from "jsonwebtoken";
import { uploadToCloudinary } from "@/lib/cloudinary";
import { getClientIp, verifyTurnstileToken } from "@/lib/turnstile";

function getDiscussAccountId(req: NextRequest): string | null {
  const auth = req.headers.get("authorization");
  if (!auth?.startsWith("Bearer ")) return null;
  const secret = process.env.JWT_SECRET;
  if (!secret) return null;
  try {
    const decoded = jwt.verify(auth.split(" ")[1], secret) as { id: string; kind: string };
    if (decoded.kind !== "discuss_account") return null;
    return decoded.id;
  } catch {
    return null;
  }
}

async function readDiscussPayload(req: NextRequest) {
  const contentType = req.headers.get("content-type") || "";
  if (!contentType.includes("multipart/form-data")) {
    const body = await req.json();
    return { body, files: [] as File[] };
  }

  const formData = await req.formData();
  const body: Record<string, string> = {};
  const files = [
    ...formData.getAll("photos"),
    ...formData.getAll("banners"),
  ].filter((value): value is File => value instanceof File && value.size > 0);

  for (const [key, value] of formData.entries()) {
    if (typeof value === "string") body[key] = value;
  }

  return { body, files: files.slice(0, 6) };
}

async function uploadDiscussPhotos(files: File[]) {
  return Promise.all(
    files.map(async (file) => {
      const buffer = Buffer.from(await file.arrayBuffer());
      const result = await uploadToCloudinary(buffer, { folder: "iiitians/discuss" });
      return { public_id: result.public_id, url: result.secure_url };
    })
  );
}

// GET /api/discuss — approved posts by default, or filter by ?status=
export async function GET(req: NextRequest) {
  try {
    await connectDB();
    const url = req.nextUrl;
    const status = url.searchParams.get("status");
    const email = url.searchParams.get("email")?.trim().toLowerCase();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const query: any = status ? { status } : { status: "approved" };
    if (email) {
      const matchingAccount = await DiscussAccount.findOne({ email }).select("_id").lean();
      query.$or = [
        { contactEmail: email },
        ...(matchingAccount ? [{ account: matchingAccount._id }] : []),
      ];
    }
    const posts = await Discuss.find(query).sort({ isPinned: -1, createdAt: -1 }).populate("account", "logo clubName collegeName");
    return NextResponse.json(posts, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (err: unknown) {
    return NextResponse.json({ message: err instanceof Error ? err.message : "Server error" }, { status: 500 });
  }
}

// POST /api/discuss — create a post (requires discuss account token)
export async function POST(req: NextRequest) {
  try {
    const accountId = getDiscussAccountId(req);
    if (!accountId) {
      return NextResponse.json({ message: "Club account login required" }, { status: 401 });
    }

    const { body, files } = await readDiscussPayload(req);
    if (!(await verifyTurnstileToken(body.turnstileToken, getClientIp(req)))) {
      return NextResponse.json({ message: "Robot verification failed. Please try again." }, { status: 403 });
    }
    await connectDB();
    const photos = await uploadDiscussPhotos(files);
    const account = await DiscussAccount.findById(accountId);
    if (!account) return NextResponse.json({ message: "Discuss account not found" }, { status: 404 });

    if (!account.isAuthorized) {
      return NextResponse.json(
        { message: "Your club account is pending admin verification. You cannot create posts until it has been approved." },
        { status: 403 }
      );
    }

    const post = await Discuss.create({
      title: body.title,
      description: body.description,
      type: body.type || "announcement",
      collegeName: account.collegeName,
      clubName: account.clubName,
      contactName: account.contactName,
      contactEmail: account.email,
      contactPhone: account.contactPhone,
      actionLink: body.actionLink,
      eventDate: body.eventDate || null,
      account: account._id,
      accountRole: account.role,
      isAuthorisedPost: account.isAuthorized,
      badgeLabel: account.badgeLabel,
      status: "pending",
      banner: photos[0],
      photos,
    });

    return NextResponse.json(post, { status: 201 });
  } catch (err: unknown) {
    return NextResponse.json({ message: err instanceof Error ? err.message : "Server error" }, { status: 400 });
  }
}
