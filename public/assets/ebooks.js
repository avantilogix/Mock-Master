import {priceText} from './course.js?v=merge-resolved-v1';
import {api} from './services.js?v=ist-payment-fixes-final';
import {payWithRazorpay} from './razorpay.js';
import {saveControl} from './saved-content.js?v=merge-resolved-v1';
import {backLink, button, createPaymentDialog, el, heading, icon, idPart, link, loadInto, run, say, status} from './ui.js?v=merge-resolved-v1';

export function showEbookStore(main, ctx, action) {
  main.append(...heading('E-book store', 'Buy protected digital books. Pay securely online with Razorpay; your e-book unlocks as soon as the payment is confirmed.'));
  const content = el('div', {class: 'grid ebook-grid'});
  main.append(content);
  loadInto(content, ctx, async () => {
    const [books, orders] = await Promise.all([
      api('/ebooks', {ctx}),
      ctx.user ? api('/ebook-orders', {ctx, auth: true}) : Promise.resolve([]),
    ]);
    const states = new Map(orders.map(order => [order.ebook, order]));
    if (!books.length) {
      content.replaceChildren(el('div', {class: 'empty-library'}, el('h2', {}, 'No E-Books Published Yet'),
        el('p', {class: 'muted'}, 'New protected digital books will appear here.')));
      return;
    }
    content.replaceChildren(...books.map(book => {
      const order = states.get(book.id);
      const owned = order?.status === 'approved';
      const rejected = order?.status === 'rejected';
      return el('article', {class: 'panel ebook-card'},
        el('div', {class: 'ebook-cover', 'aria-hidden': 'true'},
          el('span', {}, 'E-BOOK'), el('strong', {}, book.title)),
        el('div', {class: 'ebook-copy'}, owned ? el('span', {class: 'badge'}, 'Purchased') : null,
          el('h2', {}, book.title), el('p', {class: 'muted'}, book.description),
          rejected ? el('div', {class: 'rejection', role: 'alert'},
            el('strong', {}, 'Payment Not Approved'),
            el('p', {}, order.reviewNote || 'Please resubmit correct payment details.')) : null,
          el('small', {}, `${book.pages} protected pages`),
          el('div', {class: 'card-footer'},
            owned ? el('span', {class: 'muted'}, 'Approved') : el('strong', {class: 'price'}, priceText(book.price)),
            el('div', {class: 'actions ebook-actions'},
              owned ? link('Open E-Book', `#ebook/${idPart(book.id)}`, 'button') :
                ctx.user ? link(order?.status === 'pending' ? 'View Payment Status' :
                  rejected ? 'Pay Again' : 'Buy E-Book',
                  `#ebook/${idPart(book.id)}`, 'button') : action.signInLink('Sign In to Buy'),
              book.demoPages > 0 ? link('Demo', `#ebook-demo/${idPart(book.id)}`, 'button secondary') : null))));
    }));
  });
}

function paymentPanel(target, ctx, book, action) {
  loadInto(target, ctx, async () => {
    target.replaceChildren();
    const response = await api(`/ebooks/${idPart(book.id)}/payment`, {ctx, auth: true});
    const order = response?.order && typeof response.order === 'object' ? {
      ...response.order,
      status: ['approved', 'pending', 'rejected', 'cancelled'].includes(response.order.status) ?
        response.order.status : 'none',
      reference: typeof response.order.reference === 'string' ? response.order.reference : '',
    } : {status: 'none', reference: ''};
    const amount = response?.amount;
    const onlinePayment = response?.onlinePayment === true;
    const couponAvailable = response?.couponAvailable === true;
    const safeAmount = Number.isFinite(Number(amount)) ? Number(amount) : 0;
    const safeTitle = typeof book.title === 'string' && book.title.trim() &&
      !['null', 'undefined'].includes(book.title.trim().toLowerCase()) ? book.title.trim() : 'E-Book';
    if (order?.status === 'approved') {
      target.replaceChildren(el('div', {class: 'payment-status'},
        el('h2', {}, 'E-Book Unlocked'), el('p', {}, 'Your payment has been approved. Open the reader below.'),
        link('Read E-Book', `#ebook/${idPart(book.id)}`, 'button')));
      return;
    }
    if (order?.status === 'pending') {
      target.replaceChildren(el('div', {class: 'payment-status pending'},
        el('span', {class: 'status-icon'}, '◷'), el('h2', {}, 'Payment Under Review'),
        el('p', {}, `The ${safeTitle} payment is under review. It will unlock after confirmation.`),
        el('dl', {class: 'payment-summary'}, el('dt', {}, 'Amount'), el('dd', {}, priceText(safeAmount)),
          el('dt', {}, 'Reference'), el('dd', {}, order.reference))));
      return;
    }
    const onlineFeedback = status();
    const coupon = el('input', {maxlength: '30', autocomplete: 'off', placeholder: 'Enter coupon code', 'aria-label': 'Coupon code'});
    const apply = button('Apply', 'secondary');
    const remove = button('Remove', 'secondary');
    remove.hidden = true;
    const couponFeedback = status();
    let ebookQuote = {amount: safeAmount, originalAmount: safeAmount, discountAmount: 0, couponCode: ''};
    let ebookQuoteValid = true;
    const couponPanel = couponAvailable ? el('section', {class: 'checkout-coupon', 'aria-label': 'Coupon'},
      el('strong', {}, 'Have a coupon code?'),
      el('div', {class: 'coupon-entry'}, coupon, apply), remove, couponFeedback) : null;
    const onlineButton = button(`Make payment · ${priceText(safeAmount)}`);
    onlineButton.addEventListener('click', () => run(onlineButton, onlineFeedback, async () => {
      const dialog = target.closest('dialog');
      try {
        if (!ebookQuoteValid) throw new Error('Apply or remove the coupon to confirm the amount before paying.');
        await payWithRazorpay({ctx, ebookId: book.id, expectedAmount: ebookQuote.amount,
          onOpen: () => dialog?.close(), onFailed: message => say(onlineFeedback, message, true)});
      } catch (error) {
        if (dialog && !dialog.open && dialog.isConnected) dialog.showModal();
        if (error.code === 'payment-cancelled') {
          say(onlineFeedback, 'Payment cancelled. No amount was charged.');
          return;
        }
        throw error;
      }
      action.purchased(safeTitle);
    }, ''));
    const canPay = onlinePayment && safeAmount >= 100;
    const updateEbookAmount = quote => {
      ebookQuote = quote;
      const amount = Number(quote.amount);
      onlineButton.textContent = `Make payment · ${priceText(amount)}`;
      ebookSummaryAmount.textContent = priceText(amount);
      ebookSummaryCoupon.textContent = quote.couponCode ? `− ${priceText(quote.discountAmount)}` : '− ₹0';
      remove.hidden = !quote.couponCode;
      coupon.value = quote.couponCode || '';
      const payable = onlinePayment && amount >= 100;
      onlineButton.hidden = !payable;
    };
    const ebookSummaryCoupon = el('dd', {class: 'coupon-saving'}, '− ₹0');
    const ebookSummaryAmount = el('dd', {}, priceText(safeAmount));
    const refreshEbookQuote = async code => {
      ebookQuoteValid = false;
      apply.disabled = remove.disabled = onlineButton.disabled = true;
      try {
        const quote = await api(`/ebooks/${idPart(book.id)}/checkout`, {ctx, auth: true, method: 'POST',
          json: {couponCode: code}});
        ebookQuoteValid = true;
        updateEbookAmount(quote);
        say(couponFeedback, quote.couponCode ? `${quote.couponCode} applied. You save ${priceText(quote.discountAmount)}!` : '');
      } finally {
        apply.disabled = remove.disabled = onlineButton.disabled = false;
      }
    };
    apply.addEventListener('click', () => run(apply, couponFeedback,
      () => refreshEbookQuote(coupon.value.trim()), 'Checking…'));
    remove.addEventListener('click', () => run(remove, couponFeedback,
      () => refreshEbookQuote(''), 'Removing…'));
    target.replaceChildren(...[
      order?.status === 'rejected' ? el('div', {class: 'rejection', role: 'alert'},
        el('strong', {}, 'Earlier Payment Not Approved'),
        el('p', {}, order.reviewNote || 'You can pay again online below.')) : null,
      el('section', {class: 'checkout-summary', 'aria-label': 'Payment summary'},
        el('p', {class: 'checkout-course-name'}, safeTitle),
        el('h2', {}, 'Payment summary'),
        el('dl', {class: 'coupon-totals'},
          el('dt', {}, 'E-Book price'), el('dd', {}, priceText(safeAmount)),
          el('dt', {}, 'Coupon savings'), ebookSummaryCoupon,
          el('dt', {}, 'Amount to pay'), ebookSummaryAmount)),
      couponPanel,
      el('section', {class: 'checkout-coupon online-payment', 'aria-label': 'Pay online'},
        el('strong', {}, 'Secure online payment'),
        el('p', {class: 'muted'}, canPay ?
          'Pay securely by UPI, card, net banking or wallet. Your e-book unlocks as soon as the payment is confirmed.' :
          onlinePayment ? 'Online payments require a minimum amount of ₹1.' : 'Online payment is not available right now.'),
        canPay ? onlineButton : link('Contact Support', '#support', 'button secondary'), onlineFeedback)
    ].filter(child => child !== null && child !== undefined));
    await refreshEbookQuote('');
  });
}

export function showEbook(main, ctx, bookId, action) {
  const content = el('div');
  const [title] = heading('E-book');
  main.append(title, content);
  loadInto(content, ctx, async () => {
    const books = await api('/ebooks', {ctx});
    const book = books.find(item => String(item.id) === bookId);
    if (!book) throw new Error('E-book not found.');
    const orders = ctx.user ? await api('/ebook-orders', {ctx, auth: true}) : [];
    const order = orders.find(item => item.ebook === book.id);
    title.textContent = typeof book.title === 'string' && book.title.trim() &&
      !['null', 'undefined'].includes(book.title.trim().toLowerCase()) ? book.title.trim() : 'E-Book';
    content.replaceChildren(...(book.description ? [el('p', {class: 'lead'}, book.description)] : []));
    if (!ctx.user) {
      content.append(action.signInLink('Sign In to Purchase'));
      return;
    }
    if (order?.status !== 'approved') {
      const {dialog, target} = createPaymentDialog();
      const openPayment = button(order?.status === 'pending' ? 'View Payment Status' : 'Continue to Payment',
        'button ebook-payment-launch');
      openPayment.addEventListener('click', () => {
        target.replaceChildren();
        paymentPanel(target, ctx, book, action);
        if (!dialog.open) dialog.showModal();
      });
      content.append(el('section', {class: 'panel ebook-payment-launch-card'},
        el('h2', {}, order?.status === 'pending' ? 'Payment Under Review' : 'Purchase This E-Book'),
        el('p', {class: 'muted'}, order?.status === 'pending' ?
          'Check your payment status or review the submitted transaction.' :
          `Continue to payment options for ${book.title}.`),
        openPayment), dialog);
      openPayment.click();
      return;
    }
    pdfReader(content, ctx, {...book, pagePath: `/ebooks/${idPart(book.id)}/pages`,
      savedItem: {type: 'ebook', id: String(book.id), title: book.title, pages: book.pages,
        pagePath: `/ebooks/${idPart(book.id)}/pages`}});
  });
}

export function showEbookDemo(main, ctx, bookId) {
  const content = el('div');
  main.append(backLink('Back to E-Book Store', '#book-store'), content);
  loadInto(content, ctx, async () => {
    const book = await api(`/ebooks/${idPart(bookId)}/demo`, {ctx});
    content.replaceChildren(el('span', {class: 'badge'}, 'Free Demo'),
      ...heading(`${book.title} — Demo`, 'Sample pages only. The full e-book requires approved purchase.'),
      link('View Full E-Book', `#ebook/${idPart(book.id)}`, 'button secondary'));
    pdfReader(content, ctx, {...book, title: `${book.title} demo`, pagePath: `/ebooks/${idPart(book.id)}/demo/pages`, auth: false});
  });
}

export function pdfReader(main, ctx, book) {
  main.classList.add('pdf-reader');
  let page = 1;
  let zoomLevel = 100;
  let pinchStartDistance = 0;
  let pinchStartZoom = zoomLevel;
  const fitWidths = new WeakMap();
  const objectUrls = new Map();
  const loadingPages = new Set();
  const visiblePages = new Set();
  const pageNodes = Array.from({length: book.pages}, (_, index) =>
    el('article', {class: 'pdf-page-shell', 'data-page': String(index + 1),
      'aria-label': `Page ${index + 1} of ${book.pages}`}));
  const saveAction = book.savedItem ? saveControl(ctx, book.savedItem) : null;
  if (saveAction) {
    saveAction.classList.add('pdf-reader-save-action-top');
    const saveButton = saveAction.querySelector('button');
    if (saveButton) saveButton.classList.add('pdf-reader-save-top');
  }
  const imageArea = el('div', {class: 'pdf-reader-pages', role: 'region', 'aria-label': `${book.title} PDF pages`},
    pageNodes);
  if (saveAction) main.append(el('div', {class: 'pdf-reader-topbar'}, saveAction));
  main.append(el('div', {class: 'pdf-reader-scroll'}, imageArea));
  const updateZoom = newZoom => {
    zoomLevel = Math.max(50, Math.min(300, newZoom));
    for (const pageNode of pageNodes) {
      const img = pageNode.querySelector('.book-page');
      if (img) {
        let fitWidth = fitWidths.get(img);
        if (!fitWidth) {
          fitWidth = img.getBoundingClientRect().width * 100 / zoomLevel;
          fitWidths.set(img, fitWidth);
        }
        const zoomedWidth = fitWidth * zoomLevel / 100;
        img.style.width = `${zoomedWidth}px`;
        img.style.maxWidth = 'none';
        img.style.height = 'auto';
        pageNode.style.width = `${zoomedWidth}px`;
      }
    }
  };
  const touchDistance = touches => {
    const [first, second] = touches;
    return Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
  };
  const handleTouchStart = event => {
    if (event.touches.length !== 2) return;
    pinchStartDistance = touchDistance(event.touches);
    pinchStartZoom = zoomLevel;
  };
  const handleTouchMove = event => {
    if (event.touches.length !== 2 || !pinchStartDistance) return;
    event.preventDefault();
    updateZoom(pinchStartZoom * touchDistance(event.touches) / pinchStartDistance);
  };
  const handleTouchEnd = event => {
    if (event.touches.length < 2) pinchStartDistance = 0;
  };
  const placeholder = pageNumber => el('div', {class: 'pdf-page-placeholder', 'aria-hidden': 'true'},
    `Page ${pageNumber} · loading as you read`);
  const setPage = pageNumber => {
    page = Math.max(1, Math.min(book.pages, pageNumber));
  };
  const loadPage = async pageNumber => {
    const node = pageNodes[pageNumber - 1];
    if (!node || objectUrls.has(pageNumber) || loadingPages.has(pageNumber)) return;
    loadingPages.add(pageNumber);
    node.replaceChildren(placeholder(pageNumber));
    try {
      const blob = book.getPage ? await book.getPage(pageNumber) :
        await api(`${book.pagePath}/${pageNumber}`, {ctx, auth: book.auth !== false, image: true});
      if (!ctx.current()) return;
      const objectUrl = URL.createObjectURL(blob);
      objectUrls.set(pageNumber, objectUrl);
      const image = el('img', {class: 'book-page protected-reader', src: objectUrl,
        alt: `${book.title}, page ${pageNumber}`, draggable: 'false', decoding: 'async',
        style: 'width: 100%; max-width: none; height: auto;'});
      node.replaceChildren(image);
      fitWidths.set(image, image.getBoundingClientRect().width);
      if (zoomLevel !== 100) updateZoom(zoomLevel);
    } catch (error) {
      if (error.name === 'AbortError' || !ctx.current()) return;
      const retry = button('Retry page', 'secondary');
      retry.addEventListener('click', () => loadPage(pageNumber));
      node.replaceChildren(el('div', {class: 'pdf-page-error', role: 'alert'},
        el('span', {}, `Could not load page ${pageNumber}. Please check your connection and try again.`), retry));
    } finally {
      loadingPages.delete(pageNumber);
    }
  };
  const observer = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      const pageNumber = Number(entry.target.dataset.page);
      if (entry.isIntersecting) visiblePages.add(pageNumber);
      else visiblePages.delete(pageNumber);
    }
    const visible = entries.filter(entry => entry.isIntersecting)
      .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (visible) setPage(Number(visible.target.dataset.page));
    const nearby = new Set([...visiblePages].flatMap(number =>
      [number - 1, number, number + 1].filter(value => value > 0 && value <= book.pages)));
    for (const pageNumber of nearby) loadPage(pageNumber);
    for (const [pageNumber, objectUrl] of objectUrls) {
      if (Math.abs(pageNumber - page) > 3 && !visiblePages.has(pageNumber)) {
        URL.revokeObjectURL(objectUrl);
        objectUrls.delete(pageNumber);
        pageNodes[pageNumber - 1].replaceChildren(placeholder(pageNumber));
      }
    }
  }, {rootMargin: '900px 0px'}) : null;
  for (const pageNode of pageNodes) {
    observer?.observe(pageNode);
    pageNode.append(placeholder(Number(pageNode.dataset.page)));
  }
  imageArea.addEventListener('touchstart', handleTouchStart, {passive: true});
  imageArea.addEventListener('touchmove', handleTouchMove, {passive: false});
  imageArea.addEventListener('touchend', handleTouchEnd, {passive: true});
  imageArea.addEventListener('touchcancel', handleTouchEnd, {passive: true});
  ctx.signal.addEventListener('abort', () => {
    main.classList.remove('pdf-reader');
    observer?.disconnect();
    imageArea.removeEventListener('touchstart', handleTouchStart);
    imageArea.removeEventListener('touchmove', handleTouchMove);
    imageArea.removeEventListener('touchend', handleTouchEnd);
    imageArea.removeEventListener('touchcancel', handleTouchEnd);
    for (const objectUrl of objectUrls.values()) URL.revokeObjectURL(objectUrl);
    objectUrls.clear();
  }, {once: true});
  setPage(1);
  if (!observer) {
    for (let pageNumber = 1; pageNumber <= book.pages; pageNumber++) loadPage(pageNumber);
  }
}
