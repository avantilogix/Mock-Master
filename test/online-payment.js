import {createHmac} from 'node:crypto';
import {razorpayGateway} from '../firebase-functions/razorpay.js';

export const razorpaySecret = 'test-secret';

export const razorpaySignature = (orderId, paymentId) =>
  createHmac('sha256', razorpaySecret).update(`${orderId}|${paymentId}`).digest('hex');

// A Razorpay gateway that never contacts Razorpay: orders get sequential ids and amounts are echoed back.
export function fakeGateway({capturedPayment} = {}) {
  let created = 0;
  return {...razorpayGateway({keyId: 'rzp_test_key', keySecret: razorpaySecret}),
    createOrder: async ({amount}) => ({id: `order_${++created}`, amount, currency: 'INR'}),
    capturedPayment: capturedPayment || (async () => null)};
}

// Runs the same two calls the browser makes: create the order, then verify the signed payment.
export async function payOnline(request, uid, body, path = {create: '/create-order', verify: '/verify-payment'}) {
  const created = await request(path.create, uid, 'POST', body);
  if (created.status !== 201) return created;
  const {order_id: orderId} = await created.json();
  const paymentId = `pay_${orderId}`;
  return request(path.verify, uid, 'POST',
    {razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: razorpaySignature(orderId, paymentId)});
}
