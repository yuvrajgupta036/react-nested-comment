import AccountDetailTemp from "./AccountDetailTemp";

function App() {
  console.log("App Error");
  return (
    <main>
      {/* existing comment */}
      <Route
        path="whatsapp-template"
        element={<WhatsappTemplate />}
      />
      <div title="a */ b" data-re={/~/} data-t={`x */ ${id}`}>text</div>
    </main>
  );
}

export default App;
