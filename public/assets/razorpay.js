import {api} from './services.js';

const CHECKOUT_SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js';
const PAYMENT_CANCELLED = 2;
let scriptLoad;
let activePayment = null;
let paymentUnloadGuard = null;

export function paymentInProgress() { return Boolean(activePayment); }

export function cancelPaymentWarning() {
  return window.confirm('Cancel this payment? The transaction will be cancelled and you will not be charged.');
}

function paymentCancelledError(description) {
  const error = new Error(typeof description === 'string' && description.trim() ?
    description.trim() : 'Payment cancelled. You have not been charged.');
  error.code = 'payment-cancelled';
  return error;
}

function paymentFailureError(description) {
  const message = typeof description === 'string' && description.trim() ?
    description.trim() : 'Payment failed. Please try again.';
  const error = new Error(message);
  error.code = 'payment-failed';
  return error;
}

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
      if (!result || typeof result !== 'object') {
        reject(paymentCancelledError());
      } else if (result.ok) {
        if (!result.razorpay_payment_id || !result.razorpay_order_id || !result.razorpay_signature) {
          reject(paymentFailureError('Payment response was incomplete. Please try again.'));
          return;
        }
        resolve({razorpay_payment_id: result.razorpay_payment_id, razorpay_order_id: result.razorpay_order_id,
          razorpay_signature: result.razorpay_signature});
      } else if (result?.code === PAYMENT_CANCELLED || result?.cancelled === true || !result?.description) {
        reject(paymentCancelledError(result?.description));
      } else {
        reject(paymentFailureError(result.description));
      }
    };
    try {
      window.MissionSelectionPayments.open(JSON.stringify({key: order.key_id, amount: order.amount,
        order_id: order.order_id, description: order.description}));
    } catch (error) {
      reject(paymentFailureError(error?.message));
    }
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
      handler: payment => {
        if (!payment?.razorpay_payment_id || !payment?.razorpay_order_id || !payment?.razorpay_signature) {
          reject(paymentFailureError('Payment response was incomplete. Please try again.'));
          return;
        }
        resolve(payment);
      },
      modal: {ondismiss: () => reject(paymentCancelledError())},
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
  if (!order || typeof order !== 'object') throw new Error('Payment could not be started. Please try again.');
  const orderId = typeof order.order_id === 'string' ? order.order_id.trim() : '';
  const keyId = typeof order.key_id === 'string' ? order.key_id.trim() : '';
  const currency = typeof order.currency === 'string' ? order.currency : 'INR';
  const amount = Number(order.amount);
  const description = typeof order.description === 'string' && order.description.trim() ?
    order.description.trim() : (ebookId ? 'E-book purchase' : 'Course purchase');
  if (!orderId || !keyId || !Number.isFinite(amount) || amount < 100) {
    throw new Error('Payment could not be started because the order details were incomplete.');
  }
  const checkoutOrder = {...order, order_id: orderId, key_id: keyId, currency, amount, description};
  try {
    activePayment = {orderId, ebookId: ebookId || null, courseId: courseId || null};
    window.__missionPaymentInProgress = true;
    paymentUnloadGuard = event => {
      event.preventDefault();
      event.returnValue = 'Cancel this payment?';
    };
    window.addEventListener('beforeunload', paymentUnloadGuard);
    let payment;
    if (window.MissionSelectionPayments) {
      onOpen();
      payment = await openNativeCheckout(checkoutOrder);
    } else {
      await loadCheckout();
      onOpen();
      payment = await openWebCheckout(checkoutOrder, {onFailed});
    }
    return await api(verifyPath, {ctx, auth: true, method: 'POST', json: payment});
  } catch (error) {
    if (error.code === 'payment-cancelled') {
      try {
        await api('/cancel-payment', {ctx, auth: true, method: 'POST',
          json: {orderId, ebookId: ebookId || null, courseId: courseId || null}});
      } catch { /* A cancelled order is harmless even if cleanup briefly fails. */ }
      throw error;
    }
    if (error.code === 'payment-failed') throw error;
    const paymentId = error?.paymentId || '';
    throw new Error(paymentId ?
      `${error.message} Your payment ID is ${paymentId}; contact support if the ${ebookId ? 'e-book' : 'course'} is not unlocked.` :
      error.message || 'Payment could not be completed. Please try again.');
  } finally {
    activePayment = null;
    window.__missionPaymentInProgress = false;
    if (paymentUnloadGuard) window.removeEventListener('beforeunload', paymentUnloadGuard);
    paymentUnloadGuard = null;
    delete window.onNativeRazorpayResult;
  }
}
