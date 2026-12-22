export type StreamQualityPresetId = '720p30' | '720p60' | '1080p30' | '1080p60';
export type VideoCodecPreference = 'h264' | 'av1' | 'vp9';

export interface StreamQualityPreset {
  id: StreamQualityPresetId;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
  fps: number;
  maxBitrateKbps: number;
  startBitrateKbps: number;
  minBitrateKbps: number;
  contentHint: 'motion' | 'detail';
  description: string;
}

export const STREAM_QUALITY_PRESETS: Record<StreamQualityPresetId, StreamQualityPreset> = {
  '720p30': {
    id: '720p30',
    label: '720p · 30 fps',
    shortLabel: '720p30',
    width: 1280,
    height: 720,
    fps: 30,
    maxBitrateKbps: 2500,
    startBitrateKbps: 1200,
    minBitrateKbps: 600,
    contentHint: 'detail',
    description: 'Low bandwidth · crisp desktop & apps',
  },
  '720p60': {
    id: '720p60',
    label: '720p · 60 fps',
    shortLabel: '720p60',
    width: 1280,
    height: 720,
    fps: 60,
    maxBitrateKbps: 4500,
    startBitrateKbps: 2000,
    minBitrateKbps: 1000,
    contentHint: 'motion',
    description: 'Smooth 60 fps gameplay · moderate upload',
  },
  '1080p30': {
    id: '1080p30',
    label: '1080p · 30 fps',
    shortLabel: '1080p30',
    width: 1920,
    height: 1080,
    fps: 30,
    maxBitrateKbps: 4500,
    startBitrateKbps: 2000,
    minBitrateKbps: 1000,
    contentHint: 'detail',
    description: 'Sharp 1080p · strategy games & code',
  },
  '1080p60': {
    id: '1080p60',
    label: '1080p · 60 fps',
    shortLabel: '1080p60',
    width: 1920,
    height: 1080,
    fps: 60,
    maxBitrateKbps: 8000,
    startBitrateKbps: 3200,
    minBitrateKbps: 1500,
    contentHint: 'motion',
    description: 'High-motion game streaming · NVENC / AMF',
  },
};

export interface ScreenShareOptions {
  preset: StreamQualityPresetId;
  codec: VideoCodecPreference;
  includeAudio: boolean;
}

export interface LiveStreamStats {
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  codec: string;
  encoderName: string;
  hwAccelerated: boolean;
}

/**
 * Ranks WebRTC video codecs to engage Windows Media Foundation hardware encoders:
 * - H.264 Constrained High (640c) & Constrained Baseline (42e0) reliably trigger
 *   NVIDIA NVENC, AMD AMF/VCN, and Intel QSV in Chromium / Edge WebView2.
 * - AV1 uses hardware encoders on RTX 40/50 (NVENC) and RX 7000/9000 (AMF/VCN).
 */
export function selectPreferredVideoCodecs(
  preference: VideoCodecPreference,
): RTCRtpCodec[] {
  if (typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') {
    return [];
  }
  const capabilities = RTCRtpSender.getCapabilities('video');
  if (!capabilities?.codecs?.length) return [];

  const scoreCodec = (codec: RTCRtpCodec): number => {
    const mime = codec.mimeType.toLowerCase();
    const fmtp = (codec.sdpFmtpLine || '').toLowerCase();

    // Keep auxiliary codecs (rtx/red/ulpfec) at the bottom so WebRTC retains retransmission support
    if (mime === 'video/rtx' || mime === 'video/red' || mime === 'video/ulpfec') {
      return 1;
    }

    const isH264 = mime === 'video/h264';
    const isAv1 = mime === 'video/av1';
    const isVp9 = mime === 'video/vp9';
    const isVp8 = mime === 'video/vp8';

    // Within H.264, prefer packetization-mode=1 + Constrained High (640c) / Constrained Baseline (42e0)
    // which map cleanly to NVIDIA NVENC and AMD AMF/VCN MFTs on Windows.
    let h264ProfileBonus = 0;
    if (isH264) {
      if (fmtp.includes('packetization-mode=1')) h264ProfileBonus += 5;
      if (fmtp.includes('profile-level-id=640c')) h264ProfileBonus += 4;
      else if (fmtp.includes('profile-level-id=42e0')) h264ProfileBonus += 3;
      else if (fmtp.includes('profile-level-id=4200')) h264ProfileBonus += 2;
    }

    if (preference === 'h264') {
      if (isH264) return 100 + h264ProfileBonus;
      if (isAv1) return 70;
      if (isVp9) return 50;
      if (isVp8) return 30;
    } else if (preference === 'av1') {
      if (isAv1) return 100;
      if (isH264) return 80 + h264ProfileBonus;
      if (isVp9) return 50;
      if (isVp8) return 30;
    } else {
      if (isVp9) return 100;
      if (isH264) return 80 + h264ProfileBonus;
      if (isAv1) return 60;
      if (isVp8) return 30;
    }
    return 10;
  };

  return [...capabilities.codecs].sort((a, b) => scoreCodec(b) - scoreCodec(a));
}

export function applyCodecPreferences(
  transceiver: RTCRtpTransceiver,
  preference: VideoCodecPreference,
): void {
  if (typeof transceiver.setCodecPreferences !== 'function') return;
  const preferred = selectPreferredVideoCodecs(preference);
  if (preferred.length === 0) return;
  try {
    transceiver.setCodecPreferences(preferred);
  } catch (error) {
    console.warn('Could not apply video codec preferences', error);
  }
}

export async function configureGameVideoSender(
  sender: RTCRtpSender,
  preset: StreamQualityPreset,
): Promise<void> {
  const track = sender.track;
  if (track && 'contentHint' in track) {
    try {
      track.contentHint = preset.contentHint;
    } catch {
      // Ignore unsupported contentHint
    }
  }

  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.degradationPreference =
      preset.fps >= 60 ? 'maintain-framerate' : 'maintain-resolution';
    params.encodings[0].maxBitrate = preset.maxBitrateKbps * 1000;
    params.encodings[0].maxFramerate = preset.fps;
    params.encodings[0].scaleResolutionDownBy = 1;
    const extEncoding = params.encodings[0] as RTCRtpEncodingParameters & {
      priority?: string;
      networkPriority?: string;
    };
    extEncoding.priority = 'high';
    extEncoding.networkPriority = 'high';
    await sender.setParameters(params);
  } catch (error) {
    console.warn('Could not tune video sender parameters', error);
  }
}

/**
 * Tunes video SDP lines with start/min/max bitrate hints so hardware encoders ramp up
 * quickly to full 720p/1080p game clarity instead of stalling at low initial bitrates,
 * and enables high-bitrate stereo Opus for game audio tracks.
 */
export function tuneSdpForGameStreaming(
  sdp: string,
  preset: StreamQualityPreset,
  hasStereoGameAudio: boolean,
): string {
  const sections = sdp.split(/\r?\n(?=m=)/);
  const tunedSections = sections.map((section) => {
    if (section.startsWith('m=video')) {
      const lines = section.split(/\r?\n/);
      const out: string[] = [];
      let insertedBandwidth = false;

      for (const line of lines) {
        if (line.startsWith('b=AS:')) {
          out.push(`b=AS:${preset.maxBitrateKbps}`);
          insertedBandwidth = true;
          continue;
        }
        if (line.startsWith('c=IN') && !insertedBandwidth) {
          out.push(line);
          out.push(`b=AS:${preset.maxBitrateKbps}`);
          insertedBandwidth = true;
          continue;
        }
        if (line.startsWith('a=fmtp:') && !line.includes('apt=')) {
          let next = line;
          if (!next.includes('x-google-start-bitrate=')) {
            next += `;x-google-start-bitrate=${preset.startBitrateKbps}`;
          }
          if (!next.includes('x-google-min-bitrate=')) {
            next += `;x-google-min-bitrate=${preset.minBitrateKbps}`;
          }
          if (!next.includes('x-google-max-bitrate=')) {
            next += `;x-google-max-bitrate=${preset.maxBitrateKbps}`;
          }
          out.push(next);
          continue;
        }
        out.push(line);
      }
      return out.join('\r\n');
    }

    if (hasStereoGameAudio && section.startsWith('m=audio')) {
      const lines = section.split(/\r?\n/);
      // Identify Opus payload type so stereo game audio sounds rich without voice-narrowband compression
      const opusPtMatch = section.match(/a=rtpmap:(\d+)\s+opus\/48000/i);
      const opusPt = opusPtMatch?.[1];
      if (!opusPt) return section;

      return lines
        .map((line) => {
          if (line.startsWith(`a=fmtp:${opusPt} `)) {
            let next = line;
            if (!next.includes('stereo=')) next += ';stereo=1';
            if (!next.includes('sprop-stereo=')) next += ';sprop-stereo=1';
            if (!next.includes('maxaveragebitrate=')) next += ';maxaveragebitrate=128000';
            return next;
          }
          return line;
        })
        .join('\r\n');
    }

    return section;
  });

  const joined = tunedSections.join('\r\n');
  return joined.endsWith('\r\n') ? joined : `${joined}\r\n`;
}

export function isHardwareEncoderName(name: string, powerEfficient?: boolean): boolean {
  if (powerEfficient === true) return true;
  if (!name) return false;
  const lower = name.toLowerCase();
  if (
    lower.includes('openh264') ||
    lower.includes('libvpx') ||
    lower.includes('libaom') ||
    lower.includes('software')
  ) {
    return false;
  }
  return (
    lower.includes('mediafoundation') ||
    lower.includes('externalencoder') ||
    lower.includes('nvenc') ||
    lower.includes('amf') ||
    lower.includes('vcn') ||
    lower.includes('qsv') ||
    lower.includes('vaapi') ||
    lower.includes('videotoolbox') ||
    lower.includes('hardware')
  );
}

export function formatEncoderBadge(encoderName: string, hwAccelerated: boolean): string {
  const lower = encoderName.toLowerCase();
  if (lower.includes('nvenc')) return 'NVENC';
  if (lower.includes('amf') || lower.includes('vcn')) return 'AMF/VCN';
  if (lower.includes('qsv')) return 'QuickSync';
  if (hwAccelerated || lower.includes('mediafoundation') || lower.includes('externalencoder')) {
    return 'GPU HW';
  }
  return 'CPU';
}

export async function inspectOutboundVideoStats(
  sender: RTCRtpSender,
  prevSample: { bytesSent: number; timestamp: number } | null,
): Promise<{
  stats: LiveStreamStats | null;
  nextSample: { bytesSent: number; timestamp: number } | null;
}> {
  try {
    const report = await sender.getStats();
    let outbound: Record<string, unknown> | null = null;
    const codecs = new Map<string, string>();

    report.forEach((entry) => {
      const rec = entry as unknown as Record<string, unknown>;
      if (rec.type === 'codec' && typeof rec.id === 'string' && typeof rec.mimeType === 'string') {
        codecs.set(rec.id, rec.mimeType.replace(/^video\//i, '').toUpperCase());
      }
      if (rec.type === 'outbound-rtp' && rec.kind === 'video') {
        outbound = rec;
      }
    });

    if (!outbound) return { stats: null, nextSample: prevSample };

    const ob = outbound as Record<string, unknown>;
    const bytesSent = typeof ob.bytesSent === 'number' ? ob.bytesSent : 0;
    const timestamp = typeof ob.timestamp === 'number' ? ob.timestamp : Date.now();
    let bitrateKbps = 0;
    if (prevSample && timestamp > prevSample.timestamp && bytesSent >= prevSample.bytesSent) {
      const dtSec = (timestamp - prevSample.timestamp) / 1000;
      bitrateKbps = Math.round(((bytesSent - prevSample.bytesSent) * 8) / dtSec / 1000);
    }

    const encoderName =
      typeof ob.encoderImplementation === 'string' ? ob.encoderImplementation : '';
    const powerEfficient =
      typeof ob.powerEfficientEncoder === 'boolean' ? ob.powerEfficientEncoder : undefined;
    const hwAccelerated = isHardwareEncoderName(encoderName, powerEfficient);
    const codecId = typeof ob.codecId === 'string' ? ob.codecId : '';
    const codec = codecs.get(codecId) || 'H264';

    return {
      stats: {
        width: typeof ob.frameWidth === 'number' ? ob.frameWidth : 0,
        height: typeof ob.frameHeight === 'number' ? ob.frameHeight : 0,
        fps: typeof ob.framesPerSecond === 'number' ? Math.round(ob.framesPerSecond) : 0,
        bitrateKbps,
        codec,
        encoderName,
        hwAccelerated,
      },
      nextSample: { bytesSent, timestamp },
    };
  } catch {
    return { stats: null, nextSample: prevSample };
  }
}
