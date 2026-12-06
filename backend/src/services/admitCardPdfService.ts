import PDFDocument from 'pdfkit'
import QRCode from 'qrcode'
import type { AdmitCard } from '../types/models.js'

export async function generateAdmitCardPdf(admitCard: AdmitCard): Promise<Buffer> {
  const qrCode = await QRCode.toBuffer(admitCard.qrData, {
    errorCorrectionLevel: 'Q',
    margin: 1,
    scale: 5,
    type: 'png',
  })
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({
      size: 'A4',
      margin: 48,
      info: {
        Title: 'ParikshaHub Admit Card',
        Author: 'ParikshaHub',
      },
    })
    const chunks: Buffer[] = []

    document.on('data', (chunk: Buffer) => chunks.push(chunk))
    document.once('end', () => resolve(Buffer.concat(chunks)))
    document.once('error', reject)

    document.font('Helvetica-Bold').fontSize(19).text('PARIKSHAHUB', { align: 'center' })
    document.font('Helvetica').fontSize(11).text('ADMIT CARD', { align: 'center' })
    document.moveDown()
    document.font('Helvetica-Bold').fontSize(15).text(`Roll Number: ${admitCard.rollNumber}`, { align: 'center' })
    document.moveDown()
    document.moveTo(48, document.y).lineTo(547, document.y).stroke()
    document.moveDown()

    const fields: Array<[string, string]> = [
      ['Candidate name', admitCard.candidateName],
      ['Email address', admitCard.candidateEmail],
      ['Phone number', admitCard.candidatePhone],
      ['Date of birth', admitCard.dateOfBirth],
      ['Aadhaar number', admitCard.aadhaarMasked],
      ['Application ID', admitCard.applicationId],
      ['Exam', admitCard.exam],
      ['City preferences', admitCard.cityPreferences.join(' -> ')],
      ['Person with disability', admitCard.isDisabled ? 'Yes' : 'No'],
      ['Candidate category', admitCard.candidateCategory],
      ['Accommodation required', admitCard.accommodationRequired ? 'Yes' : 'No'],
      ['Application fee', admitCard.feeWaived ? '₹0 · Full waiver' : `₹${admitCard.feeAmount}`],
      ['Examination centre', `${admitCard.centre.name}, ${admitCard.centre.city}`],
      ['Centre address', admitCard.centre.address],
      ['Exam day and shift', `Day ${admitCard.shift.day} · ${admitCard.shift.name}`],
      ['Shift timing', `${admitCard.shift.startTime} – ${admitCard.shift.endTime}`],
    ]

    for (const [label, value] of fields) {
      document.font('Helvetica-Bold').fontSize(10).text(`${label}:`, { continued: true })
      document.font('Helvetica').text(value || 'Not available')
      document.moveDown(0.35)
    }

    if (document.y > 650) document.addPage()
    document.moveDown(0.4)
    document.font('Helvetica-Bold').fontSize(10).text('Admit-card details QR code')
    const qrY = document.y + 6
    document.image(qrCode, 48, qrY, { width: 120, height: 120 })
    document.font('Helvetica').fontSize(9).text(
      'Scan this code to read the candidate and examination details encoded on this admit card.',
      182,
      qrY + 10,
      { width: 315 },
    )

    document.end()
  })
}
