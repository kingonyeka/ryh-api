import {
  CloudinaryFiles,
  MEMBER_KINDS,
  MemoryFiles,
  S3Files,
  STAFF_KINDS,
  cleanName,
  detectKind,
  storeFile,
  type CloudinaryRaw,
} from './private-files';

const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(50)]);
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(50),
]);
const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50)]);
const pptx = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(50)]);

describe('what may be uploaded', () => {
  it('goes by the bytes, not the name', () => {
    expect(detectKind(pdf, MEMBER_KINDS).type).toBe('application/pdf');
    expect(detectKind(png, MEMBER_KINDS).type).toBe('image/png');
    expect(detectKind(jpg, MEMBER_KINDS).type).toBe('image/jpeg');
    expect(() => detectKind(pptx, MEMBER_KINDS)).toThrow(expect.objectContaining({ status: 415 }));
    expect(detectKind(pptx, STAFF_KINDS).ext).toBe('pptx');
    expect(() => detectKind(Buffer.from('hello'), STAFF_KINDS)).toThrow(/PDF, PNG, JPG, PPTX/);
  });

  it('cleans file names', () => {
    expect(cleanName('../../etc/pass<wd>.exe', 'pdf')).toBe('passwd.pdf');
    expect(cleanName('', 'png')).toBe('file.png');
  });

  it('stores under coaching/<folder> with a random name', async () => {
    const files = new MemoryFiles();
    const stored = await storeFile(
      files,
      'submissions/u1',
      { buffer: pdf, originalname: 'log.pdf' },
      MEMBER_KINDS,
    );
    expect(stored.key).toMatch(/^coaching\/submissions\/u1\/[0-9a-f]+\.pdf$/);
    expect(stored).toMatchObject({
      name: 'log.pdf',
      bytes: pdf.length,
      contentType: 'application/pdf',
    });
    expect(await files.signedUrl(stored.key, 'log.pdf')).toContain('memory://');
  });
});

describe('S3', () => {
  it('puts, deletes and presigns', async () => {
    const sent: unknown[] = [];
    const client = {
      send: (command: unknown) => {
        sent.push(command);
        return Promise.resolve({});
      },
      config: {},
    };
    const real = S3Files.create({
      bucket: 'b',
      region: 'us-east-1',
      credentials: { accessKeyId: 'a', secretAccessKey: 's' },
    });
    const url = await real.signedUrl('coaching/x.pdf', 'My "log".pdf', 60);
    expect(url).toContain('X-Amz-Expires=60');
    expect(url).toContain('response-content-disposition');
    const files = new S3Files('b', client as never);
    await files.put('k', pdf, 'application/pdf');
    await files.delete('k');
    expect(sent).toHaveLength(2);
  });
});

describe('Cloudinary', () => {
  it('keeps files authenticated under the folder, with expiring links', async () => {
    const calls: string[] = [];
    const api: CloudinaryRaw = {
      upload: (_body, id) => {
        calls.push(`up:${id}`);
        return Promise.resolve();
      },
      destroy: (id) => {
        calls.push(`rm:${id}`);
        return Promise.resolve();
      },
      downloadUrl: (id, exp) => `https://api.cloudinary.com/dl/${id}?exp=${exp}`,
    };
    const files = new CloudinaryFiles('ryh', api);
    await files.put('coaching/a.pdf', pdf);
    await files.delete('coaching/a.pdf');
    expect(calls).toEqual(['up:ryh/coaching/a.pdf', 'rm:ryh/coaching/a.pdf']);
    expect(await files.signedUrl('coaching/a.pdf', 'a.pdf')).toContain('ryh/coaching/a.pdf');
    expect(await new CloudinaryFiles('', api).signedUrl('k', 'k')).toContain('/dl/k?');

    const made = CloudinaryFiles.create('cloudinary://key:secret@demo', '/ryh/');
    expect(made.driver).toBe('cloudinary');
    expect(await made.signedUrl('coaching/a.pdf', 'a.pdf')).toContain('demo');
  });
});
