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

    // 1. Build System Instructions
    let systemPrompt = "";
    if (action === "generate_scenario") {
      systemPrompt = "You are a customer service scenario generator for a bank. Generate a random frustrated customer issue and opening line in 2 short sentences. Do NOT output JSON.";
    } else if (action === "grade" || (message && message.includes("PETR scorecard"))) {
      systemPrompt = "You are a BPO Quality Assurance Auditor. Evaluate the associate on Plan, Engage, Transition, Recommend. Return ONLY a single raw JSON object: {\"Plan\": \"8/10\", \"Engage\": \"7/10\", \"Transition\": \"9/10\", \"Recommend\": \"8/10\", \"Feedback\": \"Good greeting and empathy.\"}";
    } else {
      systemPrompt = "CRITICAL ROLEPLAY RULE: You are strictly the BANK CUSTOMER on the phone. The user is the bank associate helping you. Keep replies short (1-2 sentences). NEVER give associate/support instructions or pretend to be the bank.";
    }

    // -------------------------------------------------------------
    // PROVIDER 1: GROQ (Primary Text Engine)
    // -------------------------------------------------------------
    if (groqKey) {
      try {
        const modelsRes = await fetch("https://api.groq.com/openai/v1/models", {
          headers: { "Authorization": `Bearer ${groqKey}` }
        });
        const modelsData = await modelsRes.json();

        if (modelsRes.ok && Array.isArray(modelsData.data)) {
          // Strictly exclude guardrails, vision, audio, TTS, and third-party experimental models
          const textModels = modelsData.data
            .map(m => m.id)
            .filter(id => {
              const l = id.toLowerCase();
              return !l.includes("guard") && 
                     !l.includes("whisper") && 
                     !l.includes("vision") && 
                     !l.includes("embed") && 
                     !l.includes("tts") && 
                     !l.includes("audio") && 
                     !l.includes("orpheus") && 
                     !l.includes("canopylabs");
            });

          const priorityList = ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "gemma2-9b-it"];
          const selectedGroqModel = priorityList.find(p => textModels.includes(p)) || textModels[0];

          if (selectedGroqModel) {
            const cleanHistory = Array.isArray(history)
              ? history
                  .filter(h => h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string')
                  .map(h => ({ role: h.role, content: h.content }))
              : [];

            const chatRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
              method: "POST",
              headers: {
                "Authorization": `Bearer ${groqKey}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({
                model: selectedGroqModel,
                messages: [
                  { role: "system", content: systemPrompt },
                  ...cleanHistory,
                  { role: "user", content: message || "Hello" }
                ],
                temperature: action === "grade" ? 0.1 : 0.7
              })
            });

            const chatData = await chatRes.json();
            if (chatRes.ok && chatData.choices?.[0]?.message?.content) {
              return res.status(200).json({ reply: chatData.choices[0].message.content });
            }
          }
        }
      } catch (e) {
        // Fallthrough to Gemini if Groq fails
      }
    }

    // -------------------------------------------------------------
    // PROVIDER 2: GOOGLE GEMINI (Fallback Text Engine)
    // -------------------------------------------------------------
    if (geminiKey) {
      const modelsRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${geminiKey}`);
      const modelsData = await modelsRes.json();

      if (!modelsRes.ok || !modelsData.models) {
        return res.status(200).json({ 
          reply: `Gemini Key Error: ${modelsData.error?.message || "Invalid GEMINI_API_KEY."}` 
        });
      }

      // STRICT FILTER: Must support generateContent AND exclude TTS, audio, vision, embedding
      const validTextGeminiModels = modelsData.models
        .filter(m => {
          const l = m.name.toLowerCase();
          const supportsContent = Array.isArray(m.supportedGenerationMethods) && 
                                  m.supportedGenerationMethods.includes("generateContent");
          return supportsContent && 
                 !l.includes("tts") && 
                 !l.includes("audio") && 
                 !l.includes("embedding") && 
                 !l.includes("imagen") && 
                 !l.includes("realtime");
        })
        .map(m => m.name); // e.g. "models/gemini-1.5-flash"

      // Priority ordering for standard text models
      const priorityGemini = [
        "models/gemini-1.5-flash",
        "models/gemini-2.0-flash",
        "models/gemini-1.5-pro"
      ];

      const selectedGeminiModel = priorityGemini.find(p => validTextGeminiModels.includes(p)) || validTextGeminiModels[0];

      if (!selectedGeminiModel) {
        return res.status(200).json({ reply: "Error: No valid text-generation Gemini models found for your API key." });
      }

      // Format role history (user <-> model strict sequence)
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

      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/${selectedGeminiModel}:generateContent?key=${geminiKey}`;

      const geminiRes = await fetch(geminiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents: formattedHistory,
          generationConfig: { temperature: action === "grade" ? 0.1 : 0.7 }
        })
      });

      const geminiData = await geminiRes.json();
      const replyText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text;

      if (geminiRes.ok && replyText) {
        return res.status(200).json({ reply: replyText });
      }

      return res.status(200).json({ 
        reply: `Gemini Error (${selectedGeminiModel}): ${geminiData.error?.message || JSON.stringify(geminiData)}` 
      });
    }

  } catch (err) {
    return res.status(200).json({ reply: "Server Exception: " + err.message });
  }
}
