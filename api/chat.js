export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const groqKey = process.env.GROQ_API_KEY ? process.env.GROQ_API_KEY.trim() : null;
  const geminiKey = process.env.GEMINI_API_KEY ? process.env.GEMINI_API_KEY.trim() : null;

  if (!groqKey && !geminiKey) {
    return res.status(200).json({ 
      reply: "Configuration Error: Neither GROQ_API_KEY nor GEMINI_API_KEY is configured in Vercel settings." 
    });
  }

  try {
    const { message, history, action } = req.body;

    // Strict Prompts: Roleplay as Customer, anti-echo, short response
    let systemPrompt = "";
    if (action === "generate_scenario") {
      systemPrompt = "You are a frustrated bank customer calling customer service. State a random realistic problem (e.g., unauthorized card fee, locked mobile app, missing wire transfer) in 1-2 direct sentences. Do NOT offer solutions. Do NOT output JSON.";
    } else if (action === "grade" || (message && message.includes("PETR scorecard"))) {
      systemPrompt = "You are a BPO Quality Assurance Manager evaluating a customer service call. Grade the agent on Plan, Engage, Transition, Recommend (1-10 each). Output ONLY a single valid raw JSON object with no markdown: {\"Plan\": \"8/10\", \"Engage\": \"7/10\", \"Transition\": \"9/10\", \"Recommend\": \"8/10\", \"Feedback\": \"Clear greeting, showed empathy, and gave proper solution.\"}";
    } else {
      systemPrompt = `STRICT ROLEPLAY INSTRUCTIONS:
- You are strictly the BANK CUSTOMER on a live phone call.
- NEVER repeat, restate, or echo what the associate said.
- NEVER give customer support instructions or act like bank staff.
- Respond naturally and concisely (1 to 2 sentences maximum).`;
    }

    const cleanHistory = Array.isArray(history)
      ? history
          .filter(h => h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string')
          .map(h => ({ role: h.role, content: h.content }))
      : [];

    // -------------------------------------------------------------
    // PROVIDER 1: GROQ ENGINE
    // -------------------------------------------------------------
    if (groqKey) {
      const groqModels = ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"];
      
      for (const model of groqModels) {
        const chatRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${groqKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: model,
            messages: [
              { role: "system", content: systemPrompt },
              ...cleanHistory,
              { role: "user", content: message || "Hello" }
            ],
            temperature: action === "grade" ? 0.1 : 0.6,
            max_tokens: action === "grade" ? 250 : 100
          })
        });

        const chatData = await chatRes.json();
        if (chatRes.ok && chatData.choices?.[0]?.message?.content) {
          return res.status(200).json({ reply: chatData.choices[0].message.content.trim() });
        }
      }
    }

    // -------------------------------------------------------------
    // PROVIDER 2: GEMINI ENGINE (DYNAMIC MODEL DISCOVERY)
    // -------------------------------------------------------------
    if (geminiKey) {
      const modelsRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${geminiKey}`);
      const modelsData = await modelsRes.json();

      if (modelsRes.ok && Array.isArray(modelsData.models)) {
        // Filter out non-text models (TTS, audio, vision, embedding)
        const validGemini = modelsData.models
          .filter(m => {
            const l = m.name.toLowerCase();
            const supportsGenerate = Array.isArray(m.supportedGenerationMethods) && 
                                     m.supportedGenerationMethods.includes("generateContent");
            return supportsGenerate && 
                   !l.includes("tts") && !l.includes("audio") && 
                   !l.includes("embedding") && !l.includes("imagen") && !l.includes("realtime");
          })
          .map(m => m.name); // e.g. "models/gemini-2.0-flash"

        // Pick preferred active model or fallback to first valid text model
        const selectedModel = validGemini.find(m => m.includes("flash")) || 
                              validGemini.find(m => m.includes("pro")) || 
                              validGemini[0];

        if (selectedModel) {
          const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/${selectedModel}:generateContent?key=${geminiKey}`;
          
          const formattedHistory = [];
          if (Array.isArray(history)) {
            history.forEach(h => {
              if (!h || !h.content) return;
              const role = h.role === 'assistant' ? 'model' : 'user';
              if (formattedHistory.length === 0 && role === 'model') return;
              if (formattedHistory.length > 0 && formattedHistory[formattedHistory.length - 1].role === role) return;
              formattedHistory.push({ role, parts: [{ text: h.content }] });
            });
          }

          if (formattedHistory.length === 0 || formattedHistory[formattedHistory.length - 1].role !== 'user') {
            formattedHistory.push({ role: "user", parts: [{ text: message || "Hello" }] });
          }

          const geminiRes = await fetch(geminiUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              system_instruction: { parts: [{ text: systemPrompt }] },
              contents: formattedHistory,
              generationConfig: { 
                temperature: action === "grade" ? 0.1 : 0.6,
                maxOutputTokens: action === "grade" ? 250 : 100
              }
            })
          });

          const geminiData = await geminiRes.json();
          const replyText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text;

          if (geminiRes.ok && replyText) {
            return res.status(200).json({ reply: replyText.trim() });
          }
        }
      }
    }

    return res.status(200).json({ reply: "API Error: Unable to complete call. Please check your API Keys in Vercel settings." });

  } catch (err) {
    return res.status(200).json({ reply: "Server Error: " + err.message });
  }
}
