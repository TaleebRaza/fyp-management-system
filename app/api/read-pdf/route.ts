import { NextRequest, NextResponse } from 'next/server';
import { isObjectIdOrHexString } from 'mongoose';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import Project from '../../../models/Project';
import { BUCKET_NAME, getS3Client } from '../../../lib/s3-client';
import { requireCurrentUser } from '../../../lib/security/auth';
import { canAccessStoredObject } from '../../../lib/security/storage';
import { normalizeStorageKey } from '../../../lib/storageValidation';

export async function GET(req: NextRequest) {
  try {
    const currentUser = await requireCurrentUser(req);
    if (!currentUser) {
      return new NextResponse('Unauthorized: You must be logged in to view secure university documents.', { status: 401 });
    }

    const vivaSessionId = req.nextUrl.searchParams.get('vivaSessionId');
    let key: string | null;
    if (vivaSessionId !== null) {
      key = currentUser.role === 'supervisor'
        ? await findActiveVivaPdfKey(vivaSessionId, currentUser.id)
        : null;
      if (!key) {
        return new NextResponse('No PDF is available for this active Viva.', {
          status: 404,
          headers: { 'Cache-Control': 'no-store' },
        });
      }
    } else {
      key = normalizeStorageKey(req.nextUrl.searchParams.get('url'));
      if (!key) return new NextResponse('Missing or invalid document URL', { status: 400 });

      if (!await canAccessStoredObject(currentUser, key)) {
        return new NextResponse('File not found or access denied', { status: 404 });
      }
    }

    const command = new GetObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
      ResponseContentDisposition: `inline; filename="${key.split('/').pop()}"`,
      // Removed ResponseContentType override so Cloudflare serves the native file type (audio/webm OR application/pdf)
    });

    // Redirect the browser directly to the secure R2 stream (valid for 5 minutes)
    const signedUrl = await getSignedUrl(getS3Client(), command, { expiresIn: 300 });
    
    // Strict Anti-Caching Headers to prevent the UI from displaying old PDFs
    return NextResponse.redirect(signedUrl, {
      status: 307,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
      },
    });

  } catch (error) {
    console.error('Error fetching private blob:', error instanceof Error ? error.message : 'Unknown error');
    return new NextResponse('File not found or access denied', { status: 404 });
  }
}

async function findActiveVivaPdfKey(sessionId: string, supervisorId: string) {
  if (!isObjectIdOrHexString(sessionId)) return null;

  const { default: VivaSession } = await import('../../../models/VivaSession');
  const session = await VivaSession.findOne({
    _id: sessionId,
    startedAt: { $type: 'date' },
    completedAt: null,
    cancelledAt: null,
    'panelSnapshot.panelAdmin.userId': supervisorId,
  }).select('projectId').lean();
  if (!session) return null;

  const project = await Project.findById(session.projectId).select('pdfUrl').lean();
  return normalizeStorageKey(project?.pdfUrl ?? null);
}
