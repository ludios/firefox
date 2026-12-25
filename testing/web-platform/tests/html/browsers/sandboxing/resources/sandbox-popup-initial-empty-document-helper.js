// The formdata event only fires if the document's sandbox flags allow it to
// submit forms. Removing the form keeps the submission from navigating.
function canSubmitForms(win) {
  const form = win.document.createElement("form");
  let submitted = false;
  form.addEventListener("formdata", () => {
    submitted = true;
    form.remove();
  });
  win.document.body.append(form);
  form.submit();
  form.remove();
  return submitted;
}
