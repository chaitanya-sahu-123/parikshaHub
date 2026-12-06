const test = require('node:test');
const assert = require('node:assert/strict');
const { chooseAllocation } = require('../dist/domain/allocation.js');
const { HttpError, validateApplication, validateUpload } = require('../dist/domain/validation.js');

test('allocation selects an open shift in the preferred city', () => {
  const application = {
    id: 'application-1',
    payment_status: 'success',
    preferred_city: 'Jaipur',
    accommodation_required: 0,
    document_verified: 0
  };
  const centres = [
    {
      id: 'full',
      name: 'A full centre',
      city: 'Jaipur',
      accessible: true,
      capacity: 1,
      allocated: 1,
      shifts: [{ id: 'full-shift', start_time: '09:00', capacity: 1, booked: 1 }]
    },
    {
      id: 'available',
      name: 'B open centre',
      city: 'Jaipur',
      accessible: false,
      capacity: 2,
      allocated: 0,
      shifts: [{ id: 'open-shift', start_time: '09:00', capacity: 2, booked: 1 }]
    },
    {
      id: 'other-city',
      name: 'Other city',
      city: 'Delhi',
      accessible: true,
      capacity: 10,
      allocated: 0,
      shifts: [{ id: 'other-shift', start_time: '09:00', capacity: 10, booked: 0 }]
    }
  ];

  assert.deepEqual(chooseAllocation(application, centres), { centreId: 'available', shiftId: 'open-shift' });
});

test('allocation waits for payment and verified accommodation documents', () => {
  const centre = {
    id: 'accessible',
    name: 'Accessible centre',
    city: 'New Delhi',
    accessible: true,
    capacity: 1,
    allocated: 0,
    shifts: [{ id: 'morning', start_time: '09:00', capacity: 1, booked: 0 }]
  };
  const application = {
    id: 'application-2',
    payment_status: 'pending',
    preferred_city: 'New Delhi',
    accommodation_required: 1,
    document_verified: 0
  };

  assert.equal(chooseAllocation(application, [centre]), null);
  application.payment_status = 'success';
  assert.equal(chooseAllocation(application, [centre]), null);
  application.document_verified = 1;
  assert.deepEqual(chooseAllocation(application, [centre]), { centreId: 'accessible', shiftId: 'morning' });
});

test('allocation follows city preferences and leaves a full candidate for admin assignment', () => {
  const application = {
    id: 'application-3',
    payment_status: 'success',
    preferred_city: 'Hyderabad',
    second_preferred_city: 'Mumbai',
    third_preferred_city: 'Chennai',
    accommodation_required: 0,
    document_verified: 0
  };
  const centres = [
    {
      id: 'full-hyderabad',
      name: 'Hyderabad Centre',
      city: 'Hyderabad',
      accessible: true,
      capacity: 1,
      allocated: 1,
      shifts: [{ id: 'full-hyderabad-shift', start_time: '09:00', capacity: 1, booked: 1 }]
    },
    {
      id: 'full-mumbai',
      name: 'Mumbai Centre',
      city: 'Mumbai',
      accessible: true,
      capacity: 1,
      allocated: 1,
      shifts: [{ id: 'full-mumbai-shift', start_time: '09:00', capacity: 1, booked: 1 }]
    },
    {
      id: 'open-chennai',
      name: 'Chennai Centre',
      city: 'Chennai',
      accessible: true,
      capacity: 2,
      allocated: 0,
      shifts: [{ id: 'open-chennai-shift', start_time: '09:00', capacity: 2, booked: 1 }]
    }
  ];

  assert.deepEqual(chooseAllocation(application, centres), {
    centreId: 'open-chennai',
    shiftId: 'open-chennai-shift'
  });
  centres[2].shifts[0].booked = 2;
  assert.equal(chooseAllocation(application, centres), null);
  centres[1].allocated = 0;
  centres[1].shifts[0].booked = 0;
  assert.deepEqual(chooseAllocation(application, centres), {
    centreId: 'full-mumbai',
    shiftId: 'full-mumbai-shift'
  });
});

test('application requires a photo and a document for accommodation requests', () => {
  assert.throws(
    () => validateApplication({
      fullName: 'Candidate Example',
      dateOfBirth: '2007-04-15',
      phone: '+911234567890',
      preferredCity: 'Jaipur',
      secondPreferredCity: 'Mumbai',
      thirdPreferredCity: 'Hyderabad',
      aadhaarNumber: '234567890123',
      isDisabled: false,
      accommodationRequired: true,
      photo: {
        name: 'photo.png',
        mimeType: 'image/png',
        data: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
      }
    }),
    (error) => error instanceof HttpError && error.statusCode === 400
  );
});

test('application rejects duplicate city preferences and malformed Aadhaar numbers', () => {
  const application = {
    fullName: 'Candidate Example',
    dateOfBirth: '2007-04-15',
    phone: '+911234567890',
    preferredCity: 'Jaipur',
    secondPreferredCity: 'jaipur',
    thirdPreferredCity: 'Hyderabad',
    aadhaarNumber: '234567890123',
    isDisabled: false,
    accommodationRequired: false,
    photo: {
      name: 'photo.png',
      mimeType: 'image/png',
      data: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
    }
  };
  assert.throws(
    () => validateApplication(application),
    (error) => error instanceof HttpError && error.statusCode === 400
  );
  application.secondPreferredCity = 'Mumbai';
  application.aadhaarNumber = '123456789012';
  assert.throws(
    () => validateApplication(application),
    (error) => error instanceof HttpError && error.statusCode === 400
  );
});

test('upload validation rejects unsupported MIME types and oversized files', () => {
  assert.throws(
    () => validateUpload({ name: 'photo.svg', mimeType: 'image/svg+xml', data: Buffer.from('<svg/>').toString('base64') }, 'photo'),
    (error) => error instanceof HttpError && error.statusCode === 400
  );
  assert.throws(
    () => validateUpload({ name: 'photo.png', mimeType: 'image/png', data: Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64') }, 'photo'),
    (error) => error instanceof HttpError && error.statusCode === 400
  );
  assert.throws(
    () => validateUpload({ name: 'photo.png', mimeType: 'image/png', data: Buffer.from('not a PNG').toString('base64') }, 'photo'),
    (error) => error instanceof HttpError && error.statusCode === 400
  );
});
