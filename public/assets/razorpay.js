import {api} from './services.js';

const CHECKOUT_SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js';
const PAYMENT_CANCELLED = 2;
let scriptLoad;

function loadCheckout() {
  if (window.Razorpay) return Promise.resolve();
  scriptLoad ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = CHECKOUT_SCRIPT;
    script.onload = resolve;
    script.onerror = () => {
      scriptLoad = null;
      script.remove();
      reject(new Error('Could not load Razorpay checkout. Check your connection and try again.'));
    };
    document.head.append(script);
  });
  return scriptLoad;
}

// The Android app exposes Razorpay's native SDK through this bridge.
function openNativeCheckout(order) {
  return new Promise((resolve, reject) => {
    window.onNativeRazorpayResult = result => {
      delete window.onNativeRazorpayResult;
      if (result?.ok) {
        resolve({razorpay_payment_id: result.razorpay_payment_id, razorpay_order_id: result.razorpay_order_id,
          razorpay_signature: result.razorpay_signature});
      } else if (result?.code === PAYMENT_CANCELLED) {
        reject(new Error('Payment cancelled. You have not been charged.'));
      } else {
        reject(new Error(result?.description || 'Payment failed. Please try again.'));
      }
    };
    window.MissionSelectionPayments.open(JSON.stringify({key: order.key_id, amount: order.amount,
      order_id: order.order_id, description: order.description}));
  });
}

function openWebCheckout(order, {onFailed}) {
  return new Promise((resolve, reject) => {
    const checkout = new window.Razorpay({
      key: order.key_id,
      amount: order.amount,
      currency: order.currency,
      name: 'Mission Selection',
      description: order.description,
      order_id: order.order_id,
      theme: {color: '#0d57b8'},
      handler: resolve,
      modal: {ondismiss: () => reject(new Error('Payment cancelled. You have not been charged.'))},
    });
    // The modal stays open after a failure so the student can retry; only dismissal ends the attempt.
    checkout.on('payment.failed', event => onFailed(event.error?.description || 'Payment failed. Please try again.'));
    checkout.open();
  });
}

export async function payWithRazorpay({ctx, courseId, ebookId, couponCode, useCredits, expectedAmount, onOpen, onFailed}) {
  const createPath = ebookId ? `/ebooks/${encodeURIComponent(ebookId)}/razorpay-order` : '/create-order';
  const verifyPath = ebookId ? '/ebooks/razorpay-verify' : '/verify-payment';
  const order = await api(createPath, {ctx, auth: true, method: 'POST',
    json: ebookId ? {expectedAmount} : {courseId, couponCode, useCredits, expectedAmount}});
  let payment;
  if (window.MissionSelectionPayments) {
    onOpen();
    payment = await openNativeCheckout(order);
  } else {
    await loadCheckout();
    onOpen();
    payment = await openWebCheckout(order, {onFailed});
  }
  try {
    return await api(verifyPath, {ctx, auth: true, method: 'POST', json: payment});
  } catch (error) {
    throw new Error(`${error.message} Your payment ID is ${payment.razorpay_payment_id}; contact support if the ${ebookId ? 'e-book' : 'course'} is not unlocked.`);
  }
}
