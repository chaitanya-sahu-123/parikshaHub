const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDatabase } = require('../dist/database/db.js');
const { createApp } = require('../dist/app.js');

test('candidate application, simulated payment, SMS, allocation, and admin review flow', async (t) => {
  const originalAdminEmail = process.env.ADMIN_EMAIL;
  const originalAdminPassword = process.env.ADMIN_PASSWORD;
  process.env.ADMIN_EMAIL = 'admin@example.test';
  process.env.ADMIN_PASSWORD = 'a-long-test-password';
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'parikshahub-test-'));
  const db = createDatabase(path.join(tempDir, 'test.sqlite'));
  const { app } = await createApp({ db, uploadDir: path.join(tempDir, 'uploads') });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
    await fs.promises.rm(tempDir, { recursive: true, force: true });
    if (originalAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
    else process.env.ADMIN_EMAIL = originalAdminEmail;
    if (originalAdminPassword === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = originalAdminPassword;
  });

  async function send(url, method = 'GET', body, cookie) {
    const response = await fetch(`${baseUrl}${url}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const payload = await response.json();
    return { response, payload };
  }

  async function register(email, name) {
    const { response, payload } = await send('/api/register', 'POST', {
      name,
      email,
      phone: '+911234567890',
      password: 'candidate-password'
    });
    assert.equal(response.status, 201);
    return response.headers.get('set-cookie').split(';')[0];
  }

  function applicationData(preferredCity, accommodationRequired = false, isDisabled = false) {
    return {
      fullName: 'Candidate Example',
      dateOfBirth: '2007-04-15',
      phone: '+911234567890',
      preferredCity,
      secondPreferredCity: 'Mumbai',
      thirdPreferredCity: 'Hyderabad',
      aadhaarNumber: '234567890123',
      isDisabled,
      accommodationRequired,
      photo: {
        name: 'photo.png',
        mimeType: 'image/png',
        data: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
      },
      supportingDocument: accommodationRequired
        ? { name: 'support.pdf', mimeType: 'application/pdf', data: Buffer.from('%PDF-1.4 demo').toString('base64') }
        : null
    };
  }

  const candidateCookie = await register('candidate@example.test', 'Candidate One');
  const invalid = await send('/api/applications', 'POST', { fullName: 'Missing photo' }, candidateCookie);
  assert.equal(invalid.response.status, 400);

  const created = await send('/api/applications', 'POST', applicationData('New Delhi'), candidateCookie);
  assert.equal(created.response.status, 201);
  assert.equal(created.payload.application.rollNumber, null);
  assert.equal(created.payload.application.feeAmount, 500);
  assert.equal(created.payload.application.candidateCategory, 'General');
  assert.equal(created.payload.application.aadhaarNumber, undefined);
  assert.equal(created.payload.application.aadhaarLastFour, undefined);
  const applicationId = created.payload.application.id;
  const paid = await send(`/api/applications/${applicationId}/payment`, 'POST', { outcome: 'success' }, candidateCookie);
  assert.equal(paid.response.status, 200);
  assert.equal(paid.payload.application.paymentStatus, 'success');
  assert.equal(paid.payload.application.allocation.city, 'New Delhi');
  const rollNumber = paid.payload.application.rollNumber;
  assert.match(rollNumber, /^\d{10}$/);
  const listedCentres = await send('/api/centres', 'GET', undefined, candidateCookie);
  const delhiCentres = listedCentres.payload.centres.filter((centre) => centre.city === 'New Delhi');
  assert.equal(delhiCentres.length, 2);
  assert.equal(delhiCentres.reduce((total, centre) => total + centre.allocated, 0), 1);
  assert.deepEqual(delhiCentres.map((centre) => centre.capacity), [100, 100]);
  assert.equal(delhiCentres[0].shifts.length, 6);
  assert.deepEqual(delhiCentres[0].shifts.map((shift) => shift.exam_day), [1, 1, 1, 2, 2, 2]);
  assert.equal(new Set(delhiCentres[0].shifts.map((shift) => shift.capacity)).size, 1);

  const repeatedPayment = await send(`/api/applications/${applicationId}/payment`, 'POST', { outcome: 'success' }, candidateCookie);
  assert.equal(repeatedPayment.response.status, 200);
  assert.equal(repeatedPayment.payload.application.rollNumber, rollNumber);
  const conflictingPayment = await send(`/api/applications/${applicationId}/payment`, 'POST', { outcome: 'failure' }, candidateCookie);
  assert.equal(conflictingPayment.response.status, 409);

  const notices = await send('/api/notifications', 'GET', undefined, candidateCookie);
  assert.equal(notices.payload.notifications.length, 1);
  assert.match(notices.payload.notifications[0].message, /payment of INR 500 was successful/i);
  assert.match(notices.payload.notifications[0].message, /MOCK-/);

  const admitCard = await send(`/api/applications/${applicationId}/admit-card`, 'GET', undefined, candidateCookie);
  assert.equal(admitCard.response.status, 200);
  assert.equal(admitCard.payload.admitCard.candidateName, 'Candidate Example');
  assert.equal(admitCard.payload.admitCard.rollNumber, rollNumber);
  assert.equal(admitCard.payload.admitCard.candidateEmail, 'candidate@example.test');
  assert.equal(admitCard.payload.admitCard.candidatePhone, '+911234567890');
  assert.equal(admitCard.payload.admitCard.aadhaarMasked, 'XXXX-XXXX-0123');
  assert.match(admitCard.payload.admitCard.qrCodeDataUrl, /^data:image\/png;base64,/);
  assert.equal(admitCard.payload.admitCard.feeAmount, 500);
  const qrData = JSON.parse(admitCard.payload.admitCard.qrData);
  assert.equal(qrData.candidateName, admitCard.payload.admitCard.candidateName);
  assert.equal(qrData.rollNumber, rollNumber);
  assert.equal(qrData.exam, admitCard.payload.admitCard.exam);
  assert.deepEqual(qrData.centre, admitCard.payload.admitCard.centre);
  assert.deepEqual(qrData.shift, admitCard.payload.admitCard.shift);
  assert.equal(qrData.feeAmount, admitCard.payload.admitCard.feeAmount);
  const pdfResponse = await fetch(`${baseUrl}/api/applications/${applicationId}/admit-card/pdf`, {
    headers: { Cookie: candidateCookie }
  });
  assert.equal(pdfResponse.status, 200);
  assert.match(pdfResponse.headers.get('content-type'), /application\/pdf/);
  assert.match(pdfResponse.headers.get('content-disposition'), new RegExp(`admit-card-${rollNumber}\\.pdf`));
  const pdf = Buffer.from(await pdfResponse.arrayBuffer());
  assert.equal(pdf.toString('ascii', 0, 5), '%PDF-');
  assert.match(pdf.toString('latin1'), /\/Subtype\s*\/Image/);
  assert.equal(admitCard.payload.admitCard.centre.city, 'New Delhi');
  assert.equal(admitCard.payload.admitCard.shift.startTime, '09:00');
  assert.equal(admitCard.payload.admitCard.shift.day, 1);
  const photoResponse = await fetch(`${baseUrl}${admitCard.payload.admitCard.photoUrl}`, {
    headers: { Cookie: candidateCookie }
  });
  assert.equal(photoResponse.status, 200);
  assert.equal(photoResponse.headers.get('content-type'), 'image/png');

  const adminLogin = await send('/api/login', 'POST', {
    email: 'admin@example.test',
    password: 'a-long-test-password'
  });
  assert.equal(adminLogin.response.status, 200);
  const adminCookie = adminLogin.response.headers.get('set-cookie').split(';')[0];

  const otherCookie = await register('candidate2@example.test', 'Candidate Two');
  const accommodationApp = await send('/api/applications', 'POST', applicationData('Jaipur', true), otherCookie);
  assert.equal(accommodationApp.response.status, 201);
  const accommodationId = accommodationApp.payload.application.id;
  assert.equal(accommodationApp.payload.application.paymentStatus, 'success');
  assert.equal(accommodationApp.payload.application.feeWaived, true);
  assert.equal(accommodationApp.payload.application.feeAmount, 0);
  assert.equal(accommodationApp.payload.application.candidateCategory, 'Person with Disability (PwD)');
  assert.match(accommodationApp.payload.application.rollNumber, /^\d{10}$/);
  assert.equal(accommodationApp.payload.application.allocation, undefined);

  const document = accommodationApp.payload.application.uploads.find((upload) => upload.kind === 'supporting_document');
  const privateFile = await send(`/api/files/${document.id}`, 'GET', undefined, candidateCookie);
  assert.equal(privateFile.response.status, 403);
  const adminReview = await send(`/api/admin/applications/${accommodationId}/document`, 'PATCH', { verified: true }, adminCookie);
  assert.equal(adminReview.response.status, 200);
  assert.equal(adminReview.payload.application.documentVerified, true);
  assert.equal(adminReview.payload.application.allocation.city, 'Jaipur');
  const adminFile = await fetch(`${baseUrl}/api/files/${document.id}`, { headers: { Cookie: adminCookie } });
  assert.equal(adminFile.status, 200);

  const thirdCookie = await register('candidate3@example.test', 'Candidate Three');
  const thirdApplication = await send('/api/applications', 'POST', applicationData('Chennai'), thirdCookie);
  assert.equal(thirdApplication.response.status, 201);
  const thirdApplicationId = thirdApplication.payload.application.id;
  const disagreement = await send(`/api/applications/${thirdApplicationId}/payment`, 'POST', {
    callbackOutcome: 'success',
    statusOutcome: 'failure'
  }, thirdCookie);
  assert.equal(disagreement.payload.application.paymentStatus, 'pending');
  assert.equal(disagreement.payload.application.paymentDiscrepancy, true);
  assert.equal(disagreement.payload.application.rollNumber, null);
  const resolvedPayment = await send(`/api/applications/${thirdApplicationId}/payment`, 'POST', {
    callbackOutcome: 'success',
    statusOutcome: 'success'
  }, thirdCookie);
  assert.equal(resolvedPayment.payload.application.paymentStatus, 'success');
  assert.equal(resolvedPayment.payload.application.paymentDiscrepancy, false);

  const manualCentreResponse = await send('/api/admin/centres', 'POST', {
    name: 'Manual Demo Centre',
    city: 'Jaipur',
    address: 'Demo address, Jaipur',
    accessible: true,
    capacity: 1,
    shifts: [{ name: 'Morning', startTime: '09:00', endTime: '12:00', capacity: 1 }]
  }, adminCookie);
  assert.equal(manualCentreResponse.response.status, 201);
  const manualCentre = manualCentreResponse.payload.centres.find((centre) => centre.name === 'Manual Demo Centre');
  assert.equal(manualCentre.capacity, 1);
  assert.equal(manualCentre.allocated, 0);

  const assignedFirst = await send(`/api/admin/applications/${applicationId}/allocate`, 'POST', {
    centreId: manualCentre.id,
    shiftId: manualCentre.shifts[0].id
  }, adminCookie);
  assert.equal(assignedFirst.response.status, 200);
  const assignedSecond = await send(`/api/admin/applications/${accommodationId}/allocate`, 'POST', {
    centreId: manualCentre.id,
    shiftId: manualCentre.shifts[0].id
  }, adminCookie);
  assert.equal(assignedSecond.response.status, 409);

  const forbidden = await send('/api/admin/centres', 'POST', {
    name: 'Unauthorized Centre',
    city: 'Jaipur',
    address: 'A private location',
    accessible: true,
    shifts: [{ name: 'Morning', startTime: '09:00', endTime: '12:00', capacity: 10 }]
  }, candidateCookie);
  assert.equal(forbidden.response.status, 403);
});
